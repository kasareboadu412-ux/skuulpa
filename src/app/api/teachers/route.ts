import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase-server";
import { requireStaff, isSchoolAdmin, resolveRole } from "@/lib/auth-guard";
import { generateTempPassword } from "@/lib/temp-password";
import { isReservedEmail } from "@/lib/reserved-emails";
import { checkTeacherLimit } from "@/lib/plan-limits";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  const auth = await requireStaff();
  if (auth instanceof NextResponse) return auth;
  const { schoolId, role: requesterRole } = auth;

  try {
    const supabase = getServiceClient();
    const { searchParams } = new URL(request.url);
    const status = searchParams.get("status");

    // No school embed: it would hand teachers the school's settings/secrets.
    let query = supabase
      .from("teachers")
      .select("*, classes(*), teacher_subject_assignments(*, subject:subjects(*))")
      .eq("school_id", schoolId)
      .order("created_at", { ascending: false });

    if (status) query = query.eq("status", status);

    const { data, error } = await query;
    if (error) return NextResponse.json({ error: "Failed to fetch teachers" }, { status: 400 });
    if (!isSchoolAdmin(requesterRole)) {
      // Colleagues see who works here and what they teach, not how to reach them.
      const people = (data ?? []) as Array<Record<string, unknown>>;
      return NextResponse.json({
        data: people.map((p) => ({
          id: p.id, first_name: p.first_name, last_name: p.last_name, status: p.status,
          classes: p.classes, teacher_subject_assignments: p.teacher_subject_assignments,
        })),
      });
    }

    // Admins also see each person's role (it lives on their login account).
    const db = getServiceClient();
    const rows = (data ?? []) as Array<Record<string, unknown> & { user_id: string | null }>;
    const withRoles = await Promise.all(
      rows.map(async (t) => {
        if (!t.user_id) return { ...t, role: "teacher", has_login: false };
        const { data: u } = await db.auth.admin.getUserById(t.user_id);
        return { ...t, role: (u?.user && resolveRole(u.user)) || "teacher", has_login: !!u?.user };
      })
    );
    return NextResponse.json({ data: withRoles });
  } catch {
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const auth = await requireStaff();
  if (auth instanceof NextResponse) return auth;
  const { schoolId, role: requesterRole } = auth;

  // Only proprietors and admins can add staff
  if (requesterRole !== "proprietor" && requesterRole !== "admin") {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  try {
    const body = await request.json();
    const sbAdmin = getServiceClient();

    const limitError = await checkTeacherLimit(schoolId);
    if (limitError) return NextResponse.json({ error: limitError, code: "plan_limit" }, { status: 403 });

    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    const role = body.role === "admin" || body.role === "accountant" ? body.role : "teacher";

    // Strip fields we want to control here
    const providedPassword = body.password;
    const TEACHER_FIELDS = [
      "first_name", "last_name", "phone", "employee_id", "ntc_license_url",
      "certificates", "cv_url", "contract_start", "contract_end", "clock_in_method",
    ];
    const rest: Record<string, unknown> = {};
    for (const k of TEACHER_FIELDS) if (body[k] !== undefined) rest[k] = body[k];

    let userId: string | null = null;
    let tempPassword: string | null = null;

    if (email) {
      if (await isReservedEmail(email)) {
        return NextResponse.json({ error: "This email address can't be used for a staff account." }, { status: 403 });
      }

      // Check whether an auth user already exists in the teachers table for this email
      const { data: existing } = await sbAdmin
        .from("teachers")
        .select("id")
        .eq("email", email)
        .maybeSingle();
      if (existing) {
        return NextResponse.json(
          { error: "A teacher with this email already exists." },
          { status: 409 }
        );
      }

      tempPassword =
        typeof providedPassword === "string" && providedPassword.length >= 6
          ? providedPassword
          : generateTempPassword();

      const { data: authData, error: signUpError } = await sbAdmin.auth.admin.createUser({
        email,
        password: tempPassword,
        email_confirm: true,
        user_metadata: { role, school_id: schoolId, name: `${rest.first_name ?? ""} ${rest.last_name ?? ""}`.trim() },
        app_metadata: { role, school_id: schoolId },
      });

      if (signUpError || !authData?.user) {
        return NextResponse.json(
          { error: signUpError?.message || "Failed to create login account" },
          { status: 400 }
        );
      }

      userId = authData.user.id;
    }

    const { data, error } = await sbAdmin
      .from("teachers")
      .insert([{
        ...rest,
        email: email || null,
        school_id: schoolId,
        user_id: userId,
        status: "active",
      }])
      .select("*")
      .single();

    if (error) {
      // Roll back the auth user if we created one
      if (userId) {
        try { await sbAdmin.auth.admin.deleteUser(userId); } catch {}
      }
      return NextResponse.json({ error: error.message ?? "Failed to create teacher" }, { status: 400 });
    }

    return NextResponse.json(
      { data, temp_password: tempPassword },
      { status: 201 }
    );
  } catch {
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
