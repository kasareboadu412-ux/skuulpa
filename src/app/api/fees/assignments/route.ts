import { NextRequest, NextResponse } from "next/server";
import { fetchAll } from "@/lib/fetch-all";
import { findYoungerSiblings, getFeeSettings, withSiblingDiscount } from "@/lib/fee-discounts";
import { getServiceClient } from "@/lib/supabase-server";
import { requireFinance } from "@/lib/auth-guard";
import { phoneVariants } from "@/lib/parent-account";
import { checkSchoolRefs } from "@/lib/school-refs";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  const auth = await requireFinance();
  if (auth instanceof NextResponse) return auth;
  const { schoolId } = auth;

  try {
    const supabase = getServiceClient();
    const { searchParams } = new URL(request.url);
    const student_id = searchParams.get("student_id");
    const term_id = searchParams.get("term_id");

    // Scope via inner join on student → school. A school has more fee lines
    // than one request returns, so read them page by page.
    const { data, error } = await fetchAll((from, to) => {
      let query = supabase
        .from("fee_assignments")
        .select(
          "*, student:students!inner(id, first_name, last_name, school_id, admission_number, parent_primary_phone, class:classes(*)), fee_structure:fee_structures(*), term:terms(*), fee_payments(*)"
        )
        .eq("student.school_id", schoolId);
      if (student_id) query = query.eq("student_id", student_id);
      if (term_id) query = query.eq("term_id", term_id);
      return query.order("created_at", { ascending: false }).order("id").range(from, to);
    });
    if (error) return NextResponse.json({ error: "Failed to fetch fee assignments" }, { status: 400 });

    // Confirmed payments per child. Many payments (MoMo imports, a payment
    // not tied to one fee line) count against the child's whole bill.
    const { data: paid } = await fetchAll<{ student_id: string; amount_paid: number }>((from, to) => {
      let query = supabase
        .from("fee_payments")
        .select("id, student_id, amount_paid, student:students!inner(school_id)")
        .eq("student.school_id", schoolId)
        .eq("status", "confirmed");
      if (student_id) query = query.eq("student_id", student_id);
      return query.order("id").range(from, to);
    });
    const paid_by_student: Record<string, number> = {};
    for (const p of paid) paid_by_student[p.student_id] = Math.round(((paid_by_student[p.student_id] ?? 0) + Number(p.amount_paid)) * 100) / 100;

    return NextResponse.json({ data, paid_by_student });
  } catch {
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const auth = await requireFinance();
  if (auth instanceof NextResponse) return auth;
  const { schoolId } = auth;

  try {
    const supabase = getServiceClient();
    const body = await request.json();

    if (body.bulk) {
      const { class_id, fee_structure_id, term_id, skip_opt_in, apply_sibling_discount } = body;

      if (!class_id || !fee_structure_id || !term_id) {
        return NextResponse.json(
          { error: "class_id, fee_structure_id, and term_id are required for bulk assignment" },
          { status: 400 }
        );
      }

      // Verify class belongs to this school
      const { data: classRow } = await supabase
        .from("classes")
        .select("id")
        .eq("id", class_id)
        .eq("school_id", schoolId)
        .maybeSingle();

      if (!classRow) return NextResponse.json({ error: "Class not found" }, { status: 404 });

      const termError = await checkSchoolRefs(schoolId, { term_id });
      if (termError) return NextResponse.json({ error: termError }, { status: 404 });

      // Verify fee structure belongs to this school
      const { data: feeStructure } = await supabase
        .from("fee_structures")
        .select("id, amount, category")
        .eq("id", fee_structure_id)
        .eq("school_id", schoolId)
        .maybeSingle();

      if (!feeStructure) return NextResponse.json({ error: "Fee structure not found" }, { status: 404 });

      const { data: students, error: studentsError } = await supabase
        .from("students")
        .select("id")
        .eq("class_id", class_id)
        .eq("school_id", schoolId)
        .eq("status", "active");

      if (studentsError) return NextResponse.json({ error: "Failed to fetch students" }, { status: 400 });
      if (!students || students.length === 0) {
        return NextResponse.json({ error: "No active students found in this class" }, { status: 404 });
      }

      const assignments: Array<{
        student_id: string;
        fee_structure_id: string;
        term_id: string;
        amount_after_discount: number;
        is_opted_in: boolean;
      }> = students.map((student) => ({
        student_id: student.id,
        fee_structure_id,
        term_id,
        amount_after_discount: feeStructure.amount,
        is_opted_in: skip_opt_in ? true : true,
      }));

      if (apply_sibling_discount) {
        // Younger siblings (another child of the family enrolled earlier) get
        // the school's sibling discount on tuition.
        const db = getServiceClient();
        const { siblingDiscountPct } = await getFeeSettings(db, schoolId);
        const younger = await findYoungerSiblings(db, schoolId, assignments.map((a) => a.student_id));
        for (const assignment of assignments) {
          assignment.amount_after_discount = withSiblingDiscount(
            Number(feeStructure.amount),
            feeStructure.category,
            younger.has(assignment.student_id),
            siblingDiscountPct
          );
        }
      }

      // Idempotent: students who already have this fee for this term are skipped
      // (the unique(student_id, fee_structure_id, term_id) constraint) instead of
      // failing the whole batch — so re-running after adding a student just fills
      // in the newcomers.
      const { data, error } = await supabase
        .from("fee_assignments")
        .upsert(assignments, {
          onConflict: "student_id,fee_structure_id,term_id",
          ignoreDuplicates: true,
        })
        .select("*, student:students(*), fee_structure:fee_structures(*), term:terms(*)");

      if (error) return NextResponse.json({ error: "Failed to create fee assignments" }, { status: 400 });
      return NextResponse.json({ data, count: data?.length ?? 0 }, { status: 201 });
    }

    // Single fee assignment
    const { student_id, fee_structure_id, term_id, pro_rated_days, sibling_discount_pct } = body;

    if (!student_id || !fee_structure_id) {
      return NextResponse.json({ error: "student_id and fee_structure_id are required" }, { status: 400 });
    }

    const termError = await checkSchoolRefs(schoolId, { term_id });
    if (termError) return NextResponse.json({ error: termError }, { status: 404 });
    const isShare = (v: unknown, max: number) => !v || (Number(v) > 0 && Number(v) <= max);
    if (!isShare(sibling_discount_pct, 100) || !isShare(pro_rated_days, 400)) {
      return NextResponse.json({ error: "Invalid discount or number of days" }, { status: 400 });
    }

    // Verify student belongs to this school
    const { data: student } = await supabase
      .from("students")
      .select("id, parent_primary_phone, parent_secondary_phone")
      .eq("id", student_id)
      .eq("school_id", schoolId)
      .maybeSingle();

    if (!student) return NextResponse.json({ error: "Student not found" }, { status: 404 });

    const { data: feeStructure, error: fsError } = await supabase
      .from("fee_structures")
      .select("*")
      .eq("id", fee_structure_id)
      .eq("school_id", schoolId)
      .maybeSingle();

    if (fsError || !feeStructure) return NextResponse.json({ error: "Fee structure not found" }, { status: 404 });

    let amountAfterDiscount = feeStructure.amount;

    if (sibling_discount_pct && sibling_discount_pct > 0) {
      const phones = [student.parent_primary_phone, student.parent_secondary_phone]
        .filter((p): p is string => !!p)
        .flatMap(phoneVariants)
        .map((p) => `"${p}"`)
        .join(",");

      const { data: siblings } = await supabase
        .from("students")
        .select("id")
        .or(`parent_primary_phone.in.(${phones}),parent_secondary_phone.in.(${phones})`)
        .eq("school_id", schoolId)
        .neq("id", student_id);

      if (siblings && siblings.length > 0) {
        amountAfterDiscount = Math.round(feeStructure.amount * (1 - sibling_discount_pct / 100) * 100) / 100;
      }
    }

    if (pro_rated_days && term_id) {
      const { data: term } = await supabase
        .from("terms")
        .select("start_date, end_date")
        .eq("id", term_id)
        .single();

      if (term) {
        const totalDays = Math.round(
          (new Date(term.end_date).getTime() - new Date(term.start_date).getTime()) / (1000 * 60 * 60 * 24)
        );
        if (totalDays > 0) {
          amountAfterDiscount = Math.round((amountAfterDiscount / totalDays) * pro_rated_days * 100) / 100;
        }
      }
    }

    const { data, error } = await supabase
      .from("fee_assignments")
      .insert([{
        student_id,
        fee_structure_id,
        term_id: term_id || null,
        amount_after_discount: amountAfterDiscount,
        is_opted_in: body.is_opted_in ?? true,
        pro_rated_days: pro_rated_days || null,
      }])
      .select("*, student:students(*), fee_structure:fee_structures(*), term:terms(*)")
      .single();

    if (error) return NextResponse.json({ error: "Failed to create fee assignment" }, { status: 400 });
    return NextResponse.json({ data }, { status: 201 });
  } catch {
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
