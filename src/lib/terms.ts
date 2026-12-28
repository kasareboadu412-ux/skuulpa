import { getServiceClient } from "./supabase-server";
import { findYoungerSiblings, getFeeSettings, withSiblingDiscount } from "./fee-discounts";

type Db = ReturnType<typeof getServiceClient>;

const PAGE = 1000;
const CARRY_FORWARD_PREFIX = "Previous Term Balance";

/** Fetch every row of a PostgREST query, a page at a time (default cap is 1000). */
async function fetchAll<T>(
  build: (from: number, to: number) => PromiseLike<{ data: unknown; error: unknown }>
): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await build(from, from + PAGE - 1);
    if (error) throw error;
    const rows = (data ?? []) as T[];
    out.push(...rows);
    if (rows.length < PAGE) return out;
  }
}

/** Ids of the school's academic years. */
async function schoolYearIds(db: Db, schoolId: string): Promise<string[]> {
  const { data } = await db.from("academic_years").select("id").eq("school_id", schoolId);
  return ((data ?? []) as { id: string }[]).map((y) => y.id);
}

/** The school's current term id, or null. */
export async function findCurrentTermId(db: Db, schoolId: string): Promise<string | null> {
  const yearIds = await schoolYearIds(db, schoolId);
  if (yearIds.length === 0) return null;
  const { data } = await db
    .from("terms")
    .select("id")
    .in("academic_year_id", yearIds)
    .eq("is_current", true)
    .order("start_date", { ascending: false })
    .limit(1)
    .maybeSingle();
  return (data as { id: string } | null)?.id ?? null;
}

/** Load a term only if it belongs to this school. */
export async function getSchoolTerm(db: Db, schoolId: string, termId: string) {
  const { data } = await db
    .from("terms")
    .select("id, name, start_date, end_date, is_current, academic_year_id, academic_year:academic_years!inner(id, school_id)")
    .eq("id", termId)
    .eq("academic_year.school_id", schoolId)
    .maybeSingle();
  return data as {
    id: string;
    name: string;
    start_date: string;
    end_date: string;
    is_current: boolean | null;
    academic_year_id: string;
  } | null;
}

/**
 * Make `termId` the school's only current term, and its academic year the
 * only current year. Returns the previously current term id (if different).
 */
export async function setCurrentTerm(schoolId: string, termId: string): Promise<{ previousTermId: string | null }> {
  const db = getServiceClient();
  const term = await getSchoolTerm(db, schoolId, termId);
  if (!term) throw new Error("Term not found");

  const previousTermId = await findCurrentTermId(db, schoolId);
  const yearIds = await schoolYearIds(db, schoolId);

  await db.from("terms").update({ is_current: false }).in("academic_year_id", yearIds).neq("id", termId);
  await db.from("terms").update({ is_current: true }).eq("id", termId);
  await db.from("academic_years").update({ is_current: false }).eq("school_id", schoolId).neq("id", term.academic_year_id);
  await db.from("academic_years").update({ is_current: true }).eq("id", term.academic_year_id);

  return { previousTermId: previousTermId && previousTermId !== termId ? previousTermId : null };
}

/**
 * Bill every active student for `toTermId`:
 *  - fees they had last term (`fromTermId`) are carried over — tuition/other
 *    always; bus/feeding only while they still have an active subscription;
 *    fees tied to a class they are no longer in are skipped (promotions);
 *    one-off "Previous Term Balance" charges are never repeated;
 *  - plus any active tuition/other fee set up for their current class.
 * Pro-rated (mid-term joiner) amounts revert to the full fee; other
 * per-student discounts are kept. Existing charges for the term are left
 * alone, so this is safe to run twice. Unpaid balances are not copied: the
 * student's ledger already carries them across terms.
 */
export async function billStudentsForTerm(
  schoolId: string,
  fromTermId: string | null,
  toTermId: string
): Promise<{ created: number; students: number }> {
  const db = getServiceClient();
  const term = await getSchoolTerm(db, schoolId, toTermId);
  if (!term) throw new Error("Term not found");

  const students = await fetchAll<{ id: string; class_id: string | null }>((from, to) =>
    db.from("students").select("id, class_id").eq("school_id", schoolId).eq("status", "active").order("id").range(from, to)
  );
  if (students.length === 0) return { created: 0, students: 0 };
  const classOf = new Map(students.map((s) => [s.id, s.class_id]));

  // Students still on a bus / feeding plan when the new term starts.
  const stillActive = async (table: "bus_subscriptions" | "feeding_subscriptions") => {
    const rows = await fetchAll<{ student_id: string }>((from, to) =>
      db
        .from(table)
        .select("student_id, student:students!inner(school_id)")
        .eq("student.school_id", schoolId)
        .eq("is_active", true)
        .or(`end_date.is.null,end_date.gte.${term.start_date}`)
        .order("id")
        .range(from, to)
    );
    return new Set(rows.map((r) => r.student_id));
  };
  const [onBus, onFeeding] = await Promise.all([stillActive("bus_subscriptions"), stillActive("feeding_subscriptions")]);

  type Fs = { id: string; name: string; category: string; amount: number; is_active: boolean | null; class_id: string | null };
  const wanted = new Map<string, { student_id: string; fee_structure_id: string; amount: number }>();
  const add = (studentId: string, fsId: string, amount: number) => {
    const key = `${studentId}:${fsId}`;
    if (!wanted.has(key)) wanted.set(key, { student_id: studentId, fee_structure_id: fsId, amount });
  };

  if (fromTermId) {
    const previous = await fetchAll<{
      student_id: string;
      amount_after_discount: number | null;
      pro_rated_days: number | null;
      fee_structure: Fs | Fs[] | null;
    }>((from, to) =>
      db
        .from("fee_assignments")
        .select(
          "student_id, amount_after_discount, pro_rated_days, fee_structure:fee_structures!inner(id, name, category, amount, is_active, class_id), student:students!inner(school_id, status)"
        )
        .eq("term_id", fromTermId)
        .eq("student.school_id", schoolId)
        .eq("student.status", "active")
        .order("id")
        .range(from, to)
    );

    for (const a of previous) {
      const fs = Array.isArray(a.fee_structure) ? a.fee_structure[0] : a.fee_structure;
      if (!fs || fs.is_active === false || !classOf.has(a.student_id)) continue;
      if (fs.name.startsWith(CARRY_FORWARD_PREFIX)) continue;
      if (fs.class_id && fs.class_id !== classOf.get(a.student_id)) continue;
      if (fs.category === "bus" && !onBus.has(a.student_id)) continue;
      if (fs.category === "feeding" && !onFeeding.has(a.student_id)) continue;
      const amount = a.pro_rated_days ? Number(fs.amount) : Number(a.amount_after_discount ?? fs.amount);
      add(a.student_id, fs.id, amount);
    }
  }

  // Class fees for each student's current class.
  const { data: classFees } = await db
    .from("fee_structures")
    .select("id, name, category, amount, is_active, class_id")
    .eq("school_id", schoolId)
    .eq("is_active", true)
    .not("class_id", "is", null)
    .in("category", ["tuition", "other"]);
  const byClass = new Map<string, Fs[]>();
  for (const fs of (classFees ?? []) as Fs[]) {
    if (fs.name.startsWith(CARRY_FORWARD_PREFIX) || !fs.class_id) continue;
    byClass.set(fs.class_id, [...(byClass.get(fs.class_id) ?? []), fs]);
  }
  const { siblingDiscountPct } = await getFeeSettings(db, schoolId);
  const younger = siblingDiscountPct > 0 ? await findYoungerSiblings(db, schoolId, students.map((s) => s.id)) : new Set<string>();
  for (const s of students) {
    for (const fs of (s.class_id && byClass.get(s.class_id)) || []) {
      add(s.id, fs.id, withSiblingDiscount(Number(fs.amount), fs.category, younger.has(s.id), siblingDiscountPct));
    }
  }

  const rows = Array.from(wanted.values()).map((w) => ({
    student_id: w.student_id,
    fee_structure_id: w.fee_structure_id,
    term_id: toTermId,
    amount_after_discount: Math.round(w.amount * 100) / 100,
    is_opted_in: true,
  }));

  let created = 0;
  for (let i = 0; i < rows.length; i += 500) {
    const { data, error } = await db
      .from("fee_assignments")
      .upsert(rows.slice(i, i + 500), { onConflict: "student_id,fee_structure_id,term_id", ignoreDuplicates: true })
      .select("id");
    if (error) throw error;
    created += data?.length ?? 0;
  }

  return { created, students: new Set(rows.map((r) => r.student_id)).size };
}
