import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase-server";
import { requireFinance } from "@/lib/auth-guard";
import { applyEarlyPaymentDiscount } from "@/lib/fee-deadlines";
import { parseAmount } from "@/lib/money";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  const auth = await requireFinance();
  if (auth instanceof NextResponse) return auth;
  const { schoolId } = auth;

  try {
    const supabase = getServiceClient();
    const { searchParams } = new URL(request.url);
    const student_id = searchParams.get("student_id");
    const status = searchParams.get("status");
    const payment_method = searchParams.get("payment_method");
    const date_from = searchParams.get("date_from");
    const date_to = searchParams.get("date_to");
    const class_id = searchParams.get("class_id");
    const page = parseInt(searchParams.get("page") ?? "1");
    const limit = parseInt(searchParams.get("limit") ?? "50");
    const offset = (page - 1) * limit;

    let query = supabase
      .from("fee_payments")
      .select(
        "*, student:students!inner(id, first_name, last_name, school_id, class:classes(*)), fee_assignment:fee_assignments(*, fee_structure:fee_structures(*))",
        { count: "exact" }
      )
      .eq("student.school_id", schoolId);

    if (student_id) query = query.eq("student_id", student_id);
    if (status) query = query.eq("status", status);
    if (payment_method) query = query.eq("payment_method", payment_method);
    if (date_from) query = query.gte("payment_date", date_from);
    if (date_to) query = query.lte("payment_date", date_to);
    if (class_id) query = query.eq("student.class_id", class_id);

    const { data, error, count } = await query
      .order("payment_date", { ascending: false })
      .order("id")
      .range(offset, offset + limit - 1);

    if (error) return NextResponse.json({ error: "Failed to fetch payments" }, { status: 400 });
    return NextResponse.json({
      data,
      pagination: { page, limit, total: count ?? 0, totalPages: Math.ceil((count ?? 0) / limit) },
    });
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
    const { student_id, fee_assignment_id, payment_method, transaction_id, momo_reference, notes, status, payment_date } = body;

    if (!student_id) return NextResponse.json({ error: "student_id is required" }, { status: 400 });
    const amount_paid = parseAmount(body.amount_paid);
    if (amount_paid === null) {
      return NextResponse.json({ error: "Enter a payment amount greater than zero" }, { status: 400 });
    }
    // One key per payment on the screen: sending it again returns the payment
    // already recorded instead of taking the money twice.
    const idempotencyKey = typeof body.idempotency_key === "string" ? body.idempotency_key.trim().slice(0, 100) : "";

    // Must match the DB check constraint on fee_payments.payment_method.
    const ALLOWED_METHODS = ["momomtn", "momovc", "momo_at", "card", "cash", "bank"];
    if (payment_method && !ALLOWED_METHODS.includes(payment_method)) {
      return NextResponse.json(
        { error: `Invalid payment method. Allowed: ${ALLOWED_METHODS.join(", ")}` },
        { status: 400 }
      );
    }

    // Staff-recorded payments default to "confirmed" — they have the money or
    // have verified the MoMo reference. Caller can override with status="pending"
    // for unverified self-reports.
    const resolvedStatus = status === "pending" ? "pending" : "confirmed";

    // Verify student belongs to this school
    const { data: student } = await supabase
      .from("students")
      .select("id")
      .eq("id", student_id)
      .eq("school_id", schoolId)
      .maybeSingle();

    if (!student) return NextResponse.json({ error: "Student not found" }, { status: 404 });

    const findReplay = async () => {
      if (!idempotencyKey) return null;
      const { data: earlier } = await supabase
        .from("fee_payments")
        .select("*, student:students(*), fee_assignment:fee_assignments(*, fee_structure:fee_structures(*))")
        .eq("student_id", student_id)
        .eq("idempotency_key", idempotencyKey)
        .maybeSingle();
      if (!earlier) return null;
      return Number(earlier.amount_paid) === amount_paid
        ? NextResponse.json({ data: earlier, duplicate: true, early_payment_discount: 0 })
        : NextResponse.json({ error: "This payment was already recorded with a different amount" }, { status: 409 });
    };
    const replay = await findReplay();
    if (replay) return replay;

    // A transaction reference stands for one sum of money. It may be split over
    // several children or fees by hand, but not entered twice for the same one,
    // nor again after the MoMo import has recorded all of it.
    const refs = [transaction_id, momo_reference].map((r) => String(r ?? "").trim()).filter(Boolean);
    for (const column of refs.length ? ["transaction_id", "momo_reference"] : []) {
      const { data: same, error: refError } = await supabase
        .from("fee_payments")
        .select("student_id, fee_assignment_id, receipt_number, transaction_id, notes, student:students!inner(school_id)")
        .in(column, refs)
        .eq("student.school_id", schoolId)
        .in("status", ["confirmed", "pending"]);
      if (refError) return NextResponse.json({ error: "Failed to check the reference" }, { status: 400 });
      const clash = (same ?? []).find((p) =>
        (refs.includes(String(p.transaction_id)) && String(p.notes ?? "").startsWith("MoMo import")) ||
        (p.student_id === student_id && (p.fee_assignment_id ?? null) === (fee_assignment_id || null))
      );
      if (clash) {
        return NextResponse.json(
          { error: `This transaction reference is already recorded (receipt ${clash.receipt_number ?? "—"})` },
          { status: 409 }
        );
      }
    }

    const receiptNumber = `RCP-${Date.now()}-${Math.random().toString(36).substring(2, 8).toUpperCase()}`;

    let balanceBefore = 0;
    if (fee_assignment_id) {
      // The fee being paid must be this student's.
      const { data: assignment } = await supabase
        .from("fee_assignments")
        .select("amount_after_discount")
        .eq("id", fee_assignment_id)
        .eq("student_id", student_id)
        .maybeSingle();

      if (!assignment) {
        return NextResponse.json({ error: "That fee is not assigned to this student" }, { status: 400 });
      }

      if (assignment?.amount_after_discount) {
        // Only count confirmed payments to avoid inflating balance_before with pending ones
        const { data: previousPayments } = await supabase
          .from("fee_payments")
          .select("amount_paid")
          .eq("fee_assignment_id", fee_assignment_id)
          .in("status", ["confirmed"]);

        const totalPaid = previousPayments?.reduce((sum, p) => sum + Number(p.amount_paid), 0) ?? 0;
        balanceBefore = Math.max(0, Number(assignment.amount_after_discount) - totalPaid);
      }
    }

    const { data, error } = await supabase
      .from("fee_payments")
      .insert([{
        student_id,
        fee_assignment_id: fee_assignment_id || null,
        amount_paid,
        balance_before: balanceBefore,
        payment_method: payment_method || null,
        transaction_id: transaction_id || null,
        momo_reference: momo_reference || null,
        receipt_number: receiptNumber,
        idempotency_key: idempotencyKey || null,
        status: resolvedStatus,
        payment_date: payment_date || new Date().toISOString(),
        verified_at: resolvedStatus === "confirmed" ? new Date().toISOString() : null,
        notes: notes || null,
      }])
      .select("*, student:students(*), fee_assignment:fee_assignments(*, fee_structure:fee_structures(*))")
      .single();

    if (error?.code === "23505") {
      // The same request arrived twice at once and the other one got in first.
      const other = await findReplay();
      if (other) return other;
    }
    if (error) return NextResponse.json({ error: "Failed to record payment" }, { status: 400 });

    let earlyDiscount = 0;
    if (resolvedStatus === "confirmed") {
      try { earlyDiscount = await applyEarlyPaymentDiscount(schoolId, student_id, data.payment_date); } catch { /* ignore */ }
    }
    return NextResponse.json({ data, early_payment_discount: earlyDiscount }, { status: 201 });
  } catch {
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
