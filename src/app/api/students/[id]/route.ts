import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase-server";
import { isFinanceStaff, requireSchoolAdmin, requireStaff, verifyClassBelongsToSchool } from "@/lib/auth-guard";
import { ensureParentAccount, normalizeParentPhone } from "@/lib/parent-account";
import { checkStudentLimit } from "@/lib/plan-limits";

export const runtime = "nodejs";

const ALLOWED_UPDATE_FIELDS = new Set([
  "first_name", "last_name", "dob", "class_id", "admission_number",
  "parent_primary_phone", "parent_secondary_phone", "parent_email",
  "enrollment_date", "status", "medical_info", "profile_photo_url",
]);

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireStaff();
  if (auth instanceof NextResponse) return auth;
  const { schoolId } = auth;

  try {
    const { id } = await params;
    const supabase = getServiceClient();

    const { data: student, error } = await supabase
      .from("students")
      .select("*, class:classes(*)")
      .eq("id", id)
      .eq("school_id", schoolId)
      .single();

    if (error || !student) {
      return NextResponse.json({ error: "Student not found" }, { status: 404 });
    }

    const [feeAssignments, attendance, grades] = await Promise.all([
      isFinanceStaff(auth.role)
        ? supabase
            .from("fee_assignments")
            .select("*, fee_structure:fee_structures(*), term:terms(*), fee_payments(*)")
            .eq("student_id", id)
        : { data: [] },
      supabase
        .from("attendance_records")
        .select("*")
        .eq("student_id", id)
        .order("date", { ascending: false })
        .limit(60),
      supabase
        .from("assessment_scores")
        .select("*, assessment:assessments(*)")
        .eq("student_id", id),
    ]);

    return NextResponse.json({
      data: {
        ...student,
        fee_assignments: feeAssignments.data ?? [],
        attendance: attendance.data ?? [],
        grades: grades.data ?? [],
      },
    });
  } catch {
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireSchoolAdmin();
  if (auth instanceof NextResponse) return auth;
  const { schoolId } = auth;

  try {
    const { id } = await params;
    const body = await request.json();
    const supabase = getServiceClient();

    // Verify the student belongs to this school
    const { data: existing } = await supabase
      .from("students")
      .select("id, first_name, last_name, status, parent_primary_phone")
      .eq("id", id)
      .eq("school_id", schoolId)
      .maybeSingle();

    if (!existing) {
      return NextResponse.json({ error: "Student not found" }, { status: 404 });
    }

    // Whitelist updatable fields — never allow school_id, parent_user_id, etc.
    const update: Record<string, unknown> = { updated_at: new Date().toISOString() };
    for (const [key, value] of Object.entries(body)) {
      if (ALLOWED_UPDATE_FIELDS.has(key)) update[key] = value;
    }
    for (const k of ["parent_primary_phone", "parent_secondary_phone"] as const) {
      if (typeof update[k] === "string") update[k] = normalizeParentPhone(update[k] as string);
    }

    if (update.class_id && !(await verifyClassBelongsToSchool(String(update.class_id), schoolId))) {
      return NextResponse.json({ error: "Class not found" }, { status: 404 });
    }

    const prev = existing as { first_name: string; last_name: string; status: string; parent_primary_phone: string | null };

    // Re-activating a student counts against the plan's student limit.
    if (update.status === "active" && prev.status !== "active") {
      const limitError = await checkStudentLimit(schoolId);
      if (limitError) return NextResponse.json({ error: limitError, code: "plan_limit" }, { status: 403 });
    }

    // New primary parent phone → link the student to that parent's login, so
    // the new parent can sign in and the old parent's login stops seeing them.
    let parentLogin: { phone: string; pin: string } | null = null;
    const newPhone = typeof update.parent_primary_phone === "string" ? update.parent_primary_phone : null;
    if (newPhone && newPhone !== normalizeParentPhone(prev.parent_primary_phone ?? "")) {
      const result = await ensureParentAccount(newPhone, `Parent of ${prev.first_name} ${prev.last_name}`);
      update.parent_user_id = result.userId;
      if (result.created && result.pin) parentLogin = { phone: newPhone, pin: result.pin };
    }

    const { data, error } = await supabase
      .from("students")
      .update(update)
      .eq("id", id)
      .eq("school_id", schoolId)
      .select("*, class:classes(*)")
      .single();

    if (error?.code === "23505") return NextResponse.json({ error: "That admission number is already used at your school" }, { status: 409 });
    if (error) return NextResponse.json({ error: "Failed to update student" }, { status: 400 });
    return NextResponse.json({ data, parent_login: parentLogin });
  } catch {
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireStaff();
  if (auth instanceof NextResponse) return auth;
  const { schoolId, role } = auth;

  // Only proprietors and admins may remove students.
  if (role !== "proprietor" && role !== "admin") {
    return NextResponse.json({ error: "Only an admin can remove students" }, { status: 403 });
  }

  try {
    const { id } = await params;
    const supabase = getServiceClient();

    const { data, error } = await supabase
      .from("students")
      .update({ status: "withdrawn", updated_at: new Date().toISOString() })
      .eq("id", id)
      .eq("school_id", schoolId)
      .select("*, class:classes(*)")
      .single();

    if (error) return NextResponse.json({ error: "Student not found" }, { status: 404 });
    return NextResponse.json({ data });
  } catch {
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
