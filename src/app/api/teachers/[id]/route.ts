import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase-server";
import { isStaffLoginOf, requireSchoolAdmin, resolveRole } from "@/lib/auth-guard";
import { checkTeacherLimit } from "@/lib/plan-limits";

export const runtime = "nodejs";

const EDITABLE_FIELDS = ["first_name", "last_name", "phone", "employee_id", "contract_start", "contract_end"] as const;
const STATUSES = ["active", "suspended", "terminated"] as const;

type TeacherRow = {
  id: string;
  user_id: string | null;
  school_id: string;
  status: string | null;
  email: string | null;
};

/** Load a staff row in the caller's school plus its login role, if any. */
async function loadTarget(id: string, schoolId: string) {
  const db = getServiceClient();
  const { data } = await db
    .from("teachers")
    .select("id, user_id, school_id, status, email")
    .eq("id", id)
    .eq("school_id", schoolId)
    .maybeSingle();
  const row = data as TeacherRow | null;
  if (!row) return null;

  let role = "teacher";
  if (row.user_id) {
    const { data: authUser } = await db.auth.admin.getUserById(row.user_id);
    if (authUser?.user) role = resolveRole(authUser.user) || "teacher";
  }
  return { row, role };
}

/**
 * PATCH /api/teachers/[id]
 * Body (all optional): first_name, last_name, phone, employee_id,
 * contract_start, contract_end, status ("active"|"suspended"|"terminated"),
 * role ("teacher"|"admin").
 *
 * Rules: the school owner's record can't be suspended, removed or demoted;
 * nobody can change their own status or role; reactivating counts against
 * the plan's staff limit; removing (terminated) unassigns their classes.
 */
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireSchoolAdmin();
  if (auth instanceof NextResponse) return auth;
  const { schoolId, userId } = auth;

  try {
    const { id } = await params;
    const body = await request.json();
    const target = await loadTarget(id, schoolId);
    if (!target) return NextResponse.json({ error: "Teacher not found" }, { status: 404 });
    const { row, role: currentRole } = target;

    const isSelf = row.user_id === userId;
    const isOwner = currentRole === "proprietor";
    const db = getServiceClient();

    const update: Record<string, unknown> = {};
    for (const k of EDITABLE_FIELDS) {
      if (body[k] === undefined) continue;
      const v = typeof body[k] === "string" ? body[k].trim() : body[k];
      update[k] = v === "" ? null : v;
    }
    if ("first_name" in update && !update.first_name) {
      return NextResponse.json({ error: "First name is required" }, { status: 400 });
    }
    if ("last_name" in update && !update.last_name) {
      return NextResponse.json({ error: "Last name is required" }, { status: 400 });
    }
    if ("phone" in update) {
      if (!update.phone) return NextResponse.json({ error: "Phone is required" }, { status: 400 });
      update.phone = String(update.phone).replace(/\s+/g, "");
    }

    // ── Status ──
    if (body.status !== undefined && body.status !== row.status) {
      if (!STATUSES.includes(body.status)) {
        return NextResponse.json({ error: "Invalid status" }, { status: 400 });
      }
      if (isOwner) {
        return NextResponse.json({ error: "The school owner's account can't be suspended or removed." }, { status: 403 });
      }
      if (isSelf) {
        return NextResponse.json({ error: "You can't change your own status." }, { status: 403 });
      }
      if (body.status === "active") {
        const limitError = await checkTeacherLimit(schoolId);
        if (limitError) return NextResponse.json({ error: limitError, code: "plan_limit" }, { status: 403 });
      }
      update.status = body.status;
    }

    // ── Role (stored on the login account, not the teachers row) ──
    let newRole: string | null = null;
    if (body.role !== undefined && body.role !== currentRole) {
      if (body.role !== "teacher" && body.role !== "admin" && body.role !== "accountant") {
        return NextResponse.json({ error: "Role must be teacher, admin or accountant" }, { status: 400 });
      }
      if (isOwner) return NextResponse.json({ error: "The school owner's role can't be changed." }, { status: 403 });
      if (isSelf) return NextResponse.json({ error: "You can't change your own role." }, { status: 403 });
      if (!row.user_id) {
        return NextResponse.json({ error: "This person has no login account, so their role can't change." }, { status: 400 });
      }
      newRole = body.role;
    }

    if (Object.keys(update).length > 0) {
      update.updated_at = new Date().toISOString();
      const { error } = await db.from("teachers").update(update).eq("id", id).eq("school_id", schoolId);
      if (error) return NextResponse.json({ error: "Failed to update teacher" }, { status: 400 });
    }

    if (newRole && row.user_id) {
      const { data: authUser } = await db.auth.admin.getUserById(row.user_id);
      const u = authUser?.user;
      if (!u || !isStaffLoginOf(u, schoolId)) {
        return NextResponse.json({ error: "This login doesn't belong to your school's staff." }, { status: 403 });
      }
      const { error } = await db.auth.admin.updateUserById(row.user_id, {
        app_metadata: { ...(u?.app_metadata ?? {}), role: newRole, school_id: schoolId },
        user_metadata: { ...(u?.user_metadata ?? {}), role: newRole, school_id: schoolId },
      });
      if (error) return NextResponse.json({ error: "Saved details, but failed to change role" }, { status: 400 });
    }

    // Removed staff no longer teach their classes or subjects.
    if (update.status === "terminated") {
      await db.from("classes").update({ teacher_id: null }).eq("teacher_id", id).eq("school_id", schoolId);
      await db.from("teacher_subject_assignments").delete().eq("teacher_id", id);
    }

    const { data } = await db
      .from("teachers")
      .select("*, classes(*), teacher_subject_assignments(*, subject:subjects(*))")
      .eq("id", id)
      .single();

    return NextResponse.json({ data: { ...data, role: newRole ?? currentRole } });
  } catch {
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
