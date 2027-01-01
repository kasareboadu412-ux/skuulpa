import { getServiceClient } from "./supabase-server";

/** Days a school keeps its full plan after the plan or trial has ended. */
export const GRACE_DAYS = 7;

interface Plan { name: string | null; code: string | null; features: unknown; max_students: number | null; max_teachers: number | null }
interface Dates { status?: string | null; trial_ends_at?: string | null; current_period_end?: string | null }

/** When a subscription ends, and when the extras switch off. No end date: never. */
export function planEnd(sub: Dates | null): { endsAt: Date | null; offAt: Date | null; expired: boolean; lapsed: boolean } {
  const raw = sub?.status === "trial" ? sub.trial_ends_at : sub?.current_period_end;
  if (!raw) return { endsAt: null, offAt: null, expired: false, lapsed: false };
  const endsAt = new Date(raw);
  const offAt = new Date(endsAt.getTime() + GRACE_DAYS * 86_400_000);
  const now = Date.now();
  return { endsAt, offAt, expired: endsAt.getTime() < now, lapsed: offAt.getTime() < now };
}

/**
 * The school's plan. Once it has lapsed (ended, and the days of grace are over)
 * the school keeps its records and the basics of the Free plan: see getSchoolModules
 * and plan-limits.
 */
export async function getSchoolPlan(schoolId: string): Promise<{ plan: Plan | null; lapsed: boolean }> {
  const db = getServiceClient();
  const columns = "name, code, features, max_students, max_teachers";
  const { data, error } = await db
    .from("school_subscriptions")
    .select(`status, trial_ends_at, current_period_end, plan:subscription_plans(${columns})`)
    .eq("school_id", schoolId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(error.message);
  const raw = (data as { plan?: Plan | Plan[] | null } | null)?.plan;
  const plan = (Array.isArray(raw) ? raw[0] : raw) ?? null;
  if (!planEnd(data as Dates | null).lapsed) return { plan, lapsed: false };
  const { data: free } = await db.from("subscription_plans").select(columns).eq("code", "free").maybeSingle();
  return { plan: (free as Plan | null) ?? plan, lapsed: true };
}
