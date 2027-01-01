import { getServiceClient } from "./supabase-server";
import { phoneKey } from "./phone";

type Db = ReturnType<typeof getServiceClient>;

export interface FeeSettings {
  /** % off tuition for the 2nd and later child of a family. 0 = off. */
  siblingDiscountPct: number;
  /** Charge mid-term joiners only for the days left in the term. */
  prorateMidTerm: boolean;
}

export async function getFeeSettings(db: Db, schoolId: string): Promise<FeeSettings> {
  const { data } = await db.from("schools").select("settings").eq("id", schoolId).maybeSingle();
  const s = ((data as { settings?: Record<string, unknown> } | null)?.settings ?? {}) as Record<string, unknown>;
  const pct = Number(s.sibling_discount_pct ?? 0);
  return {
    siblingDiscountPct: Number.isFinite(pct) ? Math.min(100, Math.max(0, pct)) : 0,
    prorateMidTerm: s.prorate_mid_term === true,
  };
}

/**
 * Students in this set who are a younger sibling: another active student in
 * the school shares their parent phone and was enrolled earlier. The first
 * child of a family pays full price.
 */
export async function findYoungerSiblings(db: Db, schoolId: string, studentIds: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  if (studentIds.length === 0) return out;

  type Row = { id: string; parent_primary_phone: string | null; parent_secondary_phone: string | null; enrollment_date: string | null; created_at: string };
  const rows: Row[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db
      .from("students")
      .select("id, parent_primary_phone, parent_secondary_phone, enrollment_date, created_at")
      .eq("school_id", schoolId)
      .eq("status", "active")
      .order("id")
      .range(from, from + 999);
    if (error) break;
    rows.push(...((data ?? []) as Row[]));
    if ((data ?? []).length < 1000) break;
  }

  // Earliest-enrolled child per parent phone.
  const order = (r: Row) => `${r.enrollment_date ?? r.created_at.slice(0, 10)}|${r.created_at}|${r.id}`;
  const firstByPhone = new Map<string, Row>();
  for (const r of rows) {
    for (const p of [r.parent_primary_phone, r.parent_secondary_phone]) {
      if (!p) continue;
      const key = phoneKey(p);
      const cur = firstByPhone.get(key);
      if (!cur || order(r) < order(cur)) firstByPhone.set(key, r);
    }
  }

  const byId = new Map(rows.map((r) => [r.id, r]));
  for (const id of studentIds) {
    const me = byId.get(id);
    if (!me) continue;
    const phones = [me.parent_primary_phone, me.parent_secondary_phone].filter((p): p is string => !!p);
    if (phones.some((p) => firstByPhone.get(phoneKey(p))?.id !== id)) out.add(id);
  }
  return out;
}

/** Apply the sibling discount (tuition only) to an amount. */
export function withSiblingDiscount(amount: number, category: string, isYoungerSibling: boolean, pct: number): number {
  if (!isYoungerSibling || pct <= 0 || category !== "tuition") return amount;
  return Math.round(amount * (1 - pct / 100) * 100) / 100;
}

/**
 * Days of the term left from `joinDate` (inclusive) and the term's length.
 * Returns null when no pro-rating applies: joined on/before the first day, or
 * after the last day.
 */
export function remainingTermDays(
  term: { start_date: string; end_date: string },
  joinDate: string
): { days: number; total: number } | null {
  const day = 86_400_000;
  const start = Date.parse(term.start_date);
  const end = Date.parse(term.end_date);
  const join = Date.parse(joinDate);
  if (!(end > start) || !(join > start)) return null;
  const total = Math.round((end - start) / day) + 1;
  const days = Math.round((end - join) / day) + 1;
  // Joined after the term's last day (term not switched yet): charge in full.
  if (days <= 0 || days >= total) return null;
  return { days, total };
}
