import { getServiceClient } from "./supabase-server";
import { getSchoolPlan } from "./subscription";

type Limits = { maxStudents: number; maxTeachers: number; upTo: string };

/** The school's current plan limits (0 = unlimited). No plan → unlimited. */
async function getPlanLimits(schoolId: string): Promise<Limits> {
  const { plan, lapsed } = await getSchoolPlan(schoolId);
  return {
    maxStudents: Number(plan?.max_students ?? 0) || 0,
    maxTeachers: Number(plan?.max_teachers ?? 0) || 0,
    upTo: lapsed ? "Your plan has ended. Until you renew, you can have up to" : `Your ${plan?.name ?? "current"} plan allows up to`,
  };
}

/**
 * Returns an error message when adding `adding` active students would exceed
 * the school's plan, else null.
 */
export async function checkStudentLimit(schoolId: string, adding = 1): Promise<string | null> {
  const { maxStudents, upTo } = await getPlanLimits(schoolId);
  if (!maxStudents) return null;
  const { count } = await getServiceClient()
    .from("students")
    .select("id", { count: "exact", head: true })
    .eq("school_id", schoolId)
    .eq("status", "active");
  if ((count ?? 0) + adding > maxStudents) {
    return `${upTo} ${maxStudents} active students (you have ${count ?? 0}). Go to Billing to add more.`;
  }
  return null;
}

/** Same as checkStudentLimit, for active staff. */
export async function checkTeacherLimit(schoolId: string, adding = 1): Promise<string | null> {
  const { maxTeachers, upTo } = await getPlanLimits(schoolId);
  if (!maxTeachers) return null;
  const { count } = await getServiceClient()
    .from("teachers")
    .select("id", { count: "exact", head: true })
    .eq("school_id", schoolId)
    .eq("status", "active");
  if ((count ?? 0) + adding > maxTeachers) {
    return `${upTo} ${maxTeachers} active staff (you have ${count ?? 0}). Go to Billing to add more.`;
  }
  return null;
}
