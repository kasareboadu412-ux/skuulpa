import { getSchoolPlan } from "./subscription";
import { getPlanModules } from "./modules-shared";

export * from "./modules-shared";

/**
 * Resolve the set of gated modules a school may use, based on its current
 * subscription plan. All modules when the school has no plan; none once the
 * plan has lapsed (fees, attendance and the parent portal are never gated).
 */
export async function getSchoolModules(schoolId: string): Promise<string[]> {
  const { plan, lapsed } = await getSchoolPlan(schoolId);
  return lapsed ? [] : getPlanModules(plan?.features);
}
