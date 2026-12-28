import { getServiceClient } from "./supabase-server";

type Limits = { maxStudents: number; maxTeachers: number; planName: string | null };

/** The school's current plan limits (0 = unlimited). No plan → unlimited. */
async function getPlanLimits(schoolId: string): Promise<Limits> {
  const db = getServiceClient();
  const { data: sub } = await db
    .from("school_subscriptions")
    .select("created_at, plan:subscription_plans(name, max_students, max_teachers)")
    .eq("school_id", schoolId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  type Plan = { name: string | null; max_students: number | null; max_teachers: number | null };
  const raw = (sub as { plan?: Plan | Plan[] | null } | null)?.plan;
  const plan = Array.isArray(raw) ? raw[0] : raw;
  return {
    maxStudents: Number(plan?.max_students ?? 0) || 0,
    maxTeachers: Number(plan?.max_teachers ?? 0) || 0,
    planName: plan?.name ?? null,
  };
}

/**
 * Returns an error message when adding `adding` active students would exceed
 * the school's plan, else null.
 */
export async function checkStudentLimit(schoolId: string, adding = 1): Promise<string | null> {
  const { maxStudents, planName } = await getPlanLimits(schoolId);
  if (!maxStudents) return null;
  const { count } = await getServiceClient()
    .from("students")
    .select("id", { count: "exact", head: true })
    .eq("school_id", schoolId)
    .eq("status", "active");
  if ((count ?? 0) + adding > maxStudents) {
    return `Your ${planName ?? "current"} plan allows up to ${maxStudents} active students (you have ${count ?? 0}). Upgrade your plan in Billing to add more.`;
  }
  return null;
}

/** Same as checkStudentLimit, for active staff. */
export async function checkTeacherLimit(schoolId: string, adding = 1): Promise<string | null> {
  const { maxTeachers, planName } = await getPlanLimits(schoolId);
  if (!maxTeachers) return null;
  const { count } = await getServiceClient()
    .from("teachers")
    .select("id", { count: "exact", head: true })
    .eq("school_id", schoolId)
    .eq("status", "active");
  if ((count ?? 0) + adding > maxTeachers) {
    return `Your ${planName ?? "current"} plan allows up to ${maxTeachers} active staff (you have ${count ?? 0}). Upgrade your plan in Billing to add more.`;
  }
  return null;
}
