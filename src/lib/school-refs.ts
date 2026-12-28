import { getServiceClient } from "./supabase-server";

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
  refs: { subject_id?: unknown; term_id?: unknown }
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
