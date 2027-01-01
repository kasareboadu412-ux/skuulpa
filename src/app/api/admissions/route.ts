import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase-server";
import { forbidUnlessAdmin, requireStaffModule } from "@/lib/auth-guard";
import { ensureParentAccount, phoneVariants } from "@/lib/parent-account";
import { applyCurrentTermClassFees } from "@/lib/apply-fees";
import { generateAdmissionNumber } from "@/lib/admission";
import { checkStudentLimit } from "@/lib/plan-limits";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  const auth = await requireStaffModule("admissions");
  if (auth instanceof NextResponse) return auth;
  const { schoolId } = auth;

  try {
    const supabase = getServiceClient();
    const { searchParams } = new URL(request.url);
    const status = searchParams.get("status");
    const applied_class_id = searchParams.get("applied_class_id");
    const page = parseInt(searchParams.get("page") ?? "1");
    const limit = parseInt(searchParams.get("limit") ?? "50");
    const offset = (page - 1) * limit;

    let query = supabase
      .from("admission_applications")
      .select("*, applied_class:classes(*)", { count: "exact" })
      .eq("school_id", schoolId)
      .order("created_at", { ascending: false });

    if (status) query = query.eq("status", status);
    if (applied_class_id) query = query.eq("applied_class_id", applied_class_id);

    const { data, error, count } = await query.range(offset, offset + limit - 1);
    if (error) return NextResponse.json({ error: "Failed to fetch applications" }, { status: 400 });
    return NextResponse.json({ data, pagination: { page, limit, total: count ?? 0 } });
  } catch {
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

// POST is intentionally public — parents submit applications without logging in.
// school_id comes from the request body; we verify the school exists before inserting.
export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const {
      school_id,
      child_first_name,
      child_last_name,
      dob,
      birth_cert_url,
      passport_url,
      parent_first_name,
      parent_last_name,
      parent_phone,
      parent_secondary_phone,
      parent_email,
      applied_class_id,
      notes,
    } = body;

    if (!school_id || !child_first_name || !child_last_name || !parent_first_name || !parent_last_name || !parent_phone) {
      return NextResponse.json(
        { error: "Required fields: school_id, child_first_name, child_last_name, parent_first_name, parent_last_name, parent_phone" },
        { status: 400 }
      );
    }

    const db = getServiceClient();

    // Verify the school exists
    const { data: school } = await db.from("schools").select("id, status").eq("id", school_id).maybeSingle();
    if (!school || (school as { status?: string }).status === "suspended" || (school as { status?: string }).status === "disabled") {
      return NextResponse.json({ error: "School not found" }, { status: 404 });
    }

    if (applied_class_id) {
      const { data: cls } = await db
        .from("classes").select("id").eq("id", applied_class_id).eq("school_id", school_id).maybeSingle();
      if (!cls) return NextResponse.json({ error: "Class not found" }, { status: 400 });
    }

    const { data, error } = await db
      .from("admission_applications")
      .insert([{
        school_id,
        child_first_name,
        child_last_name,
        dob: dob ?? null,
        birth_cert_url: birth_cert_url ?? null,
        passport_url: passport_url ?? null,
        parent_first_name,
        parent_last_name,
        parent_phone: String(parent_phone).replace(/\s+/g, ""),
        parent_secondary_phone: parent_secondary_phone ? String(parent_secondary_phone).replace(/\s+/g, "") : null,
        parent_email: parent_email ?? null,
        applied_class_id: applied_class_id ?? null,
        status: "pending",
        application_fee_paid: false,
        notes: notes ?? null,
      }])
      .select("*, applied_class:classes(*)")
      .single();

    if (error) return NextResponse.json({ error: "Failed to submit application" }, { status: 400 });
    return NextResponse.json({ data }, { status: 201 });
  } catch {
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function PATCH(request: NextRequest) {
  const auth = await requireStaffModule("admissions");
  if (auth instanceof NextResponse) return auth;
  const notAdmin = forbidUnlessAdmin(auth);
  if (notAdmin) return notAdmin;
  const { schoolId } = auth;

  try {
    const supabase = getServiceClient();
    const body = await request.json();
    const { id, status, notes } = body;

    if (!id || !status) return NextResponse.json({ error: "id and status are required" }, { status: 400 });

    const validStatuses = ["pending", "accepted", "rejected", "waitlisted"];
    if (!validStatuses.includes(status)) {
      return NextResponse.json({ error: `status must be one of: ${validStatuses.join(", ")}` }, { status: 400 });
    }

    const { data: application } = await supabase
      .from("admission_applications")
      .select("*")
      .eq("id", id)
      .eq("school_id", schoolId)
      .single();

    if (!application) return NextResponse.json({ error: "Application not found" }, { status: 404 });

    // Enrol the child the first time an application is accepted (whether or
    // not the application fee has been paid), before flipping the status, so
    // a failed enrolment leaves the application re-acceptable.
    const enrolling = status === "accepted" && application.status !== "accepted";
    let parentLogin: { phone: string; pin: string } | null = null;
    let studentId: string | null = null;

    if (enrolling) {
      const db = getServiceClient();
      const { data: existingStudent } = await db
        .from("students")
        .select("id")
        .eq("school_id", schoolId)
        .in("parent_primary_phone", phoneVariants(application.parent_phone))
        .eq("first_name", application.child_first_name)
        .eq("last_name", application.child_last_name)
        .limit(1)
        .maybeSingle();

      if (existingStudent) {
        studentId = (existingStudent as { id: string }).id;
      } else {
        const limitError = await checkStudentLimit(schoolId);
        if (limitError) return NextResponse.json({ error: limitError, code: "plan_limit" }, { status: 403 });

        const admissionNumber = await generateAdmissionNumber(db, schoolId);

        // Provision a parent login account so the new family can access the portal.
        const parentName = `${application.parent_first_name} ${application.parent_last_name}`;
        const parentResult = await ensureParentAccount(application.parent_phone, parentName);

        const { data: newStudent, error: studentError } = await db.from("students").insert([{
          school_id: schoolId,
          first_name: application.child_first_name,
          last_name: application.child_last_name,
          dob: application.dob,
          admission_number: admissionNumber,
          class_id: application.applied_class_id,
          parent_primary_phone: application.parent_phone,
          parent_secondary_phone: application.parent_secondary_phone,
          parent_email: application.parent_email,
          parent_user_id: parentResult.userId,
          enrollment_date: new Date().toISOString().split("T")[0],
          status: "active",
        }]).select("id").single();

        if (studentError || !newStudent) {
          return NextResponse.json(
            { error: `Could not enrol the student: ${studentError?.message ?? "unknown error"}` },
            { status: 400 }
          );
        }
        studentId = (newStudent as { id: string }).id;

        // Auto-apply the current term's class fees to the new student.
        await applyCurrentTermClassFees(schoolId, studentId, application.applied_class_id);

        if (parentResult.created && parentResult.pin) {
          parentLogin = { phone: application.parent_phone, pin: parentResult.pin };
        }
      }
    }

    const { data, error } = await supabase
      .from("admission_applications")
      .update({ status, notes: notes ?? application.notes, updated_at: new Date().toISOString() })
      .eq("id", id)
      .eq("school_id", schoolId)
      .select("*, applied_class:classes(*)")
      .single();

    if (error) return NextResponse.json({ error: "Failed to update application" }, { status: 400 });

    if (enrolling) {
      return NextResponse.json({ data, parent_login: parentLogin, student_id: studentId });
    }
    return NextResponse.json({ data });
  } catch {
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
