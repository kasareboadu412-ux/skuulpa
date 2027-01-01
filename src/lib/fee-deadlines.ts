import { getServiceClient } from "./supabase-server";
import { fetchAll } from "@/lib/fetch-all";
import { defaultLateFeeDate } from "./fee-dates";

export { defaultLateFeeDate };

type Db = ReturnType<typeof getServiceClient>;

/**
 * Early-payment discount and late fee.
 *
 * - Early payment: a family that clears the student's whole balance within
 *   `fee_due_days` of the term starting (default 30) gets
 *   `early_payment_discount_pct` off that term's tuition, credited as an
 *   "Early Payment Discount" line.
 * - Late fee: from each term's late-fee date (school setting
 *   `late_fee_dates[termId]`; by default one month before the term ends, so
 *   it hits those still paying in the term's last month) an admin can charge
 *   `late_fee_amount` once per term to every student who still owes, as a
 *   "Late Payment Fee" line.
 *
 * Both are one-off lines on the student's account: they are never repeated
 * into the next term or copied to new students.
 */
export const EARLY_DISCOUNT_NAME = "Early Payment Discount";
export const LATE_FEE_NAME = "Late Payment Fee";
const ONE_OFF_PREFIXES = ["Previous Term Balance", EARLY_DISCOUNT_NAME, LATE_FEE_NAME];

/** Fee lines that belong to one term only (balances, discounts, penalties). */
export function isOneOffFee(name: string | null | undefined): boolean {
  return !!name && ONE_OFF_PREFIXES.some((p) => name.startsWith(p));
}

export interface DeadlineSettings {
  earlyPaymentDiscountPct: number;
  lateFeeAmount: number;
  feeDueDays: number;
  lateFeeDates: Record<string, string>; // termId → YYYY-MM-DD
}

export async function getDeadlineSettings(db: Db, schoolId: string): Promise<DeadlineSettings> {
  const { data } = await db.from("schools").select("settings").eq("id", schoolId).maybeSingle();
  const s = ((data as { settings?: Record<string, unknown> } | null)?.settings ?? {}) as Record<string, unknown>;
  const num = (v: unknown, d: number) => (Number.isFinite(Number(v)) ? Number(v) : d);
  return {
    earlyPaymentDiscountPct: Math.min(100, Math.max(0, num(s.early_payment_discount_pct, 0))),
    lateFeeAmount: Math.max(0, num(s.late_fee_amount, 0)),
    feeDueDays: Math.min(366, Math.max(0, Math.round(num(s.fee_due_days, 30)))),
    lateFeeDates: cleanDates(s.late_fee_dates),
  };
}

function cleanDates(v: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (v && typeof v === "object") {
    for (const [k, d] of Object.entries(v as Record<string, unknown>)) {
      if (typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d)) out[k] = d;
    }
  }
  return out;
}

export interface TermDue {
  id: string;
  name: string;
  start_date: string;
  due_date: string; // early-payment deadline, YYYY-MM-DD
  late_fee_date: string; // late fees can be charged from this day
  late_fee_date_is_default: boolean;
}

export async function currentTermDue(db: Db, schoolId: string, settings: DeadlineSettings): Promise<TermDue | null> {
  const { data } = await db
    .from("terms")
    .select("id, name, start_date, end_date, academic_year:academic_years!inner(school_id)")
    .eq("is_current", true)
    .eq("academic_year.school_id", schoolId)
    .maybeSingle();
  const t = data as { id: string; name: string; start_date: string; end_date: string } | null;
  if (!t?.start_date || !t.end_date) return null;
  const due = new Date(Date.parse(t.start_date) + settings.feeDueDays * 86_400_000).toISOString().slice(0, 10);
  const custom = settings.lateFeeDates[t.id];
  return {
    id: t.id,
    name: t.name,
    start_date: t.start_date,
    due_date: due,
    late_fee_date: custom ?? defaultLateFeeDate(t.end_date),
    late_fee_date_is_default: !custom,
  };
}

/** Find or create the hidden fee structure that holds one kind of one-off line. */
async function oneOffStructure(db: Db, schoolId: string, name: string, category: string): Promise<string | null> {
  const { data: found } = await db
    .from("fee_structures").select("id").eq("school_id", schoolId).eq("name", name).limit(1).maybeSingle();
  if (found) return (found as { id: string }).id;
  const { data } = await db
    .from("fee_structures")
    .insert({ school_id: schoolId, name, category, amount: 0, frequency: "custom", is_active: false })
    .select("id")
    .single();
  return (data as { id: string } | null)?.id ?? null;
}

/** Balance owed per student: all charges minus confirmed payments. */
export async function balances(db: Db, studentIds: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>(studentIds.map((id) => [id, 0]));
  for (let i = 0; i < studentIds.length; i += 200) {
    const chunk = studentIds.slice(i, i + 200);
    // 200 children have well over 1,000 fee lines across terms: read every page.
    const { data: charges, error: chargesError } = await fetchAll<{ student_id: string; amount_after_discount: number | null }>((from, to) =>
      db.from("fee_assignments").select("id, student_id, amount_after_discount").in("student_id", chunk).order("id").range(from, to));
    if (chargesError) throw new Error(chargesError.message);
    for (const c of charges) {
      out.set(c.student_id, (out.get(c.student_id) ?? 0) + Number(c.amount_after_discount ?? 0));
    }
    const { data: paid, error: paidError } = await fetchAll<{ student_id: string; amount_paid: number }>((from, to) =>
      db.from("fee_payments").select("id, student_id, amount_paid").in("student_id", chunk).eq("status", "confirmed").order("id").range(from, to));
    if (paidError) throw new Error(paidError.message);
    for (const p of paid) {
      out.set(p.student_id, (out.get(p.student_id) ?? 0) - Number(p.amount_paid));
    }
  }
  for (const [k, v] of out) out.set(k, Math.round(v * 100) / 100);
  return out;
}

/**
 * Call after a confirmed payment. If it was made by the due date and the
 * student now owes nothing beyond the discount itself, credit the discount.
 * Returns the amount credited (0 when it doesn't apply or was already given).
 */
export async function applyEarlyPaymentDiscount(
  schoolId: string,
  studentId: string,
  paidOn: string | null | undefined
): Promise<number> {
  const db = getServiceClient();
  const settings = await getDeadlineSettings(db, schoolId);
  if (settings.earlyPaymentDiscountPct <= 0) return 0;
  const term = await currentTermDue(db, schoolId, settings);
  if (!term) return 0;
  const day = (paidOn ? String(paidOn) : new Date().toISOString()).slice(0, 10);
  if (day > term.due_date) return 0;

  const { data: lines } = await db
    .from("fee_assignments")
    .select("amount_after_discount, fee_structure:fee_structures!inner(name, category)")
    .eq("student_id", studentId)
    .eq("term_id", term.id);
  type Line = { amount_after_discount: number | null; fee_structure: { name: string; category: string } | { name: string; category: string }[] };
  let tuition = 0;
  for (const l of (lines ?? []) as unknown as Line[]) {
    const fs = Array.isArray(l.fee_structure) ? l.fee_structure[0] : l.fee_structure;
    if (fs?.name === EARLY_DISCOUNT_NAME) return 0; // already given this term
    if (fs?.category === "tuition" && !isOneOffFee(fs.name)) tuition += Number(l.amount_after_discount ?? 0);
  }
  const discount = Math.round(tuition * settings.earlyPaymentDiscountPct) / 100;
  if (discount <= 0) return 0;

  const owed = (await balances(db, [studentId])).get(studentId) ?? 0;
  if (owed > discount + 0.005) return 0;

  const structureId = await oneOffStructure(db, schoolId, EARLY_DISCOUNT_NAME, "tuition");
  if (!structureId) return 0;
  const { data, error } = await db
    .from("fee_assignments")
    .upsert(
      { student_id: studentId, fee_structure_id: structureId, term_id: term.id, amount_after_discount: -discount, is_opted_in: true },
      { onConflict: "student_id,fee_structure_id,term_id", ignoreDuplicates: true }
    )
    .select("id");
  return !error && (data ?? []).length > 0 ? discount : 0;
}

/**
 * Call after a payment is refunded or voided. If the family still owes without
 * it, take back any early-payment discount given on or after the day it was
 * paid: the bill was not cleared after all. Returns the amount taken back.
 */
export async function withdrawEarlyPaymentDiscount(schoolId: string, studentId: string, paidOn: string): Promise<number> {
  const db = getServiceClient();
  const { data, error } = await db
    .from("fee_assignments")
    .select("id, amount_after_discount, created_at, fee_structure:fee_structures!inner(name, school_id)")
    .eq("student_id", studentId)
    .eq("fee_structure.name", EARLY_DISCOUNT_NAME)
    .eq("fee_structure.school_id", schoolId)
    .gte("created_at", String(paidOn).slice(0, 10));
  if (error) throw new Error(error.message);
  if (!data.length) return 0;
  if (((await balances(db, [studentId])).get(studentId) ?? 0) <= 0.005) return 0;
  const { error: deleteError } = await db.from("fee_assignments").delete().in("id", data.map((l) => l.id));
  if (deleteError) throw new Error(deleteError.message);
  return Math.round(data.reduce((s, l) => s - Number(l.amount_after_discount ?? 0), 0) * 100) / 100;
}

export interface LateFeeRun {
  term: TermDue | null;
  amount: number;
  due: boolean; // the late-fee date has arrived
  overdue: Array<{ student_id: string; name: string; balance: number }>;
  charged: number;
}

/**
 * Students who still owe on or after the current term's late-fee date and have not yet
 * been charged this term's late fee. With `charge`, add the fee to each.
 */
export async function lateFees(schoolId: string, charge: boolean): Promise<LateFeeRun> {
  const db = getServiceClient();
  const settings = await getDeadlineSettings(db, schoolId);
  const term = await currentTermDue(db, schoolId, settings);
  const today = new Date().toISOString().slice(0, 10);
  const run: LateFeeRun = { term, amount: settings.lateFeeAmount, due: !!term && today >= term.late_fee_date, overdue: [], charged: 0 };
  if (!term || !run.due || settings.lateFeeAmount <= 0) return run;

  const { data: list, error: listError } = await fetchAll<{ id: string; first_name: string; last_name: string }>((from, to) => db
    .from("students").select("id, first_name, last_name").eq("school_id", schoolId).eq("status", "active").order("id").range(from, to));
  if (listError) throw new Error(listError.message);
  if (list.length === 0) return run;

  const { data: already, error: alreadyError } = await fetchAll<{ student_id: string }>((from, to) => db
    .from("fee_assignments")
    .select("student_id, fee_structure:fee_structures!inner(name, school_id)")
    .eq("term_id", term.id)
    .eq("fee_structure.name", LATE_FEE_NAME)
    .eq("fee_structure.school_id", schoolId)
    .order("id")
    .range(from, to));
  if (alreadyError) throw new Error(alreadyError.message);
  const charged = new Set(already.map((a) => a.student_id));

  const owed = await balances(db, list.map((s) => s.id));
  run.overdue = list
    .filter((s) => !charged.has(s.id) && (owed.get(s.id) ?? 0) > 0.005)
    .map((s) => ({ student_id: s.id, name: `${s.first_name} ${s.last_name}`, balance: owed.get(s.id) ?? 0 }))
    .sort((a, b) => b.balance - a.balance);

  if (charge && run.overdue.length > 0) {
    const structureId = await oneOffStructure(db, schoolId, LATE_FEE_NAME, "other");
    if (structureId) {
      const rows = run.overdue.map((o) => ({
        student_id: o.student_id,
        fee_structure_id: structureId,
        term_id: term.id,
        amount_after_discount: settings.lateFeeAmount,
        is_opted_in: true,
      }));
      const { data } = await db
        .from("fee_assignments")
        .upsert(rows, { onConflict: "student_id,fee_structure_id,term_id", ignoreDuplicates: true })
        .select("id");
      run.charged = (data ?? []).length;
    }
  }
  return run;
}
