import { isSchoolAdmin } from "./auth-guard";
import { getServiceClient } from "./supabase-server";

/** A school row without what only its admins may see: SMS key and payroll. */
export function hideSchoolSecrets<T extends { settings?: unknown }>(school: T, role: string): T {
  if (isSchoolAdmin(role)) return school;
  const settings = { ...((school.settings as Record<string, unknown> | null) ?? {}) };
  delete settings.arkesel_api_key;
  delete settings.payroll_staff;
  return { ...school, settings };
}

/** The signed-in staff member's teachers.id in this school (earliest row). */
export async function myTeacherId(userId: string, schoolId: string): Promise<string | null> {
  const { data } = await getServiceClient()
    .from("teachers")
    .select("id")
    .eq("user_id", userId)
    .eq("school_id", schoolId)
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();
  return (data as { id: string } | null)?.id ?? null;
}

/**
 * Check that optional subject/term ids belong to this school.
 * Returns an error message, or null when every given id is valid.
 */
export async function checkSchoolRefs(
  schoolId: string,
  refs: { subject_id?: unknown; term_id?: unknown; academic_year_id?: unknown }
): Promise<string | null> {
  const db = getServiceClient();
  if (refs.subject_id) {
    const { data } = await db
      .from("subjects").select("id").eq("id", String(refs.subject_id)).eq("school_id", schoolId).maybeSingle();
    if (!data) return "Subject not found";
  }
  if (refs.term_id) {
    const { data } = await db
      .from("terms")
      .select("id, academic_year:academic_years!inner(school_id)")
      .eq("id", String(refs.term_id))
      .eq("academic_year.school_id", schoolId)
      .maybeSingle();
    if (!data) return "Term not found";
  }
  if (refs.academic_year_id) {
    const { data } = await db
      .from("academic_years").select("id").eq("id", String(refs.academic_year_id)).eq("school_id", schoolId).maybeSingle();
    if (!data) return "Academic year not found";
  }
  return null;
}

/** Copy only the listed keys from a request body; "" becomes null. */
export function pick(body: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of keys) {
    if (body[k] === undefined) continue;
    out[k] = body[k] === "" ? null : body[k];
  }
  return out;
}

/**
 * Whether this staff member may take attendance or record work for a class:
 * admins for any class; a teacher only for a class they are class teacher of
 * or teach a subject in.
 */
export async function canWorkWithClass(
  auth: { userId: string; schoolId: string; role: string },
  classId: string
): Promise<boolean> {
  if (isSchoolAdmin(auth.role)) return true;
  const teacherId = await myTeacherId(auth.userId, auth.schoolId);
  if (!teacherId) return false;
  const db = getServiceClient();
  const { data: own } = await db
    .from("classes").select("id").eq("id", classId).eq("school_id", auth.schoolId).eq("teacher_id", teacherId).maybeSingle();
  if (own) return true;
  const { data: assigned } = await db
    .from("teacher_subject_assignments").select("id").eq("class_id", classId).eq("teacher_id", teacherId).limit(1).maybeSingle();
  return !!assigned;
}
