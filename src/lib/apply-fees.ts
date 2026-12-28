import { getServiceClient } from "./supabase-server";
import { findYoungerSiblings, getFeeSettings, remainingTermDays, withSiblingDiscount } from "./fee-discounts";

/**
 * Auto-apply the current term's class fees to a newly enrolled student.
 *
 * When a student joins a class, they owe the same recurring fees as everyone
 * else in that class for the current term. Rather than forcing staff to re-run
 * a bulk class assignment (which previously collided with existing students on
 * the `unique(student_id, fee_structure_id, term_id)` constraint), we create the
 * matching fee assignments for just this student.
 *
 * Discounts: younger siblings get the school's sibling discount on tuition,
 * and — when the school turns on pro-rating — a child joining after the term
 * started pays only for the days left.
 *
 * Only non-optional categories ("tuition", "other") are auto-applied. Opt-in
 * services ("bus", "feeding") are deliberately skipped — those are assigned
 * explicitly when a family subscribes to them.
 *
 * Idempotent: uses an upsert that ignores rows the student already has.
 */
export async function applyCurrentTermClassFees(
  schoolId: string,
  studentId: string,
  classId: string | null,
  options: { prorate?: boolean } = {}
): Promise<{ count: number; termId: string | null }> {
  if (!classId) return { count: 0, termId: null };

  const db = getServiceClient();

  // Resolve the school's current term.
  const { data: term } = await db
    .from("terms")
    .select("id, start_date, end_date, academic_year:academic_years!inner(school_id)")
    .eq("is_current", true)
    .eq("academic_year.school_id", schoolId)
    .maybeSingle();

  const termId = (term as { id: string } | null)?.id ?? null;
  if (!termId) return { count: 0, termId: null };

  // Collect the non-optional fee structures this class is charged this term.
  // Base amounts are used (not classmates' discounted amounts) because discounts
  // such as sibling/pro-rating are student-specific.
  const owed = new Map<string, { amount: number; category: string }>();

  // Source 1: structures explicitly tied to this class.
  const { data: classStructures } = await db
    .from("fee_structures")
    .select("id, amount, category")
    .eq("school_id", schoolId)
    .eq("class_id", classId)
    .eq("is_active", true)
    .in("category", ["tuition", "other"]);

  for (const s of (classStructures ?? []) as { id: string; amount: number; category: string }[]) {
    owed.set(s.id, { amount: Number(s.amount), category: s.category });
  }

  // Source 2: structures that classmates already carry this term (covers fees
  // assigned in bulk from a class-less structure). Skip opt-in services.
  const { data: classmates } = await db
    .from("students")
    .select("id")
    .eq("school_id", schoolId)
    .eq("class_id", classId)
    .eq("status", "active")
    .neq("id", studentId);

  const classmateIds = (classmates ?? []).map((c: { id: string }) => c.id);
  if (classmateIds.length > 0) {
    const { data: existing } = await db
      .from("fee_assignments")
      .select("fee_structure_id, fee_structure:fee_structures!inner(amount, category, is_active)")
      .in("student_id", classmateIds)
      .eq("term_id", termId);

    type FsRel = { amount: number; category: string; is_active: boolean };
    for (const e of (existing ?? []) as unknown as {
      fee_structure_id: string;
      fee_structure: FsRel | FsRel[] | null;
    }[]) {
      const fs = Array.isArray(e.fee_structure) ? e.fee_structure[0] : e.fee_structure;
      if (!fs || !fs.is_active) continue;
      if (fs.category !== "tuition" && fs.category !== "other") continue;
      if (!owed.has(e.fee_structure_id)) owed.set(e.fee_structure_id, { amount: Number(fs.amount), category: fs.category });
    }
  }

  if (owed.size === 0) return { count: 0, termId };

  const settings = await getFeeSettings(db, schoolId);
  const younger = (await findYoungerSiblings(db, schoolId, [studentId])).has(studentId);

  let proRate: { days: number; total: number } | null = null;
  if (settings.prorateMidTerm && options.prorate !== false) {
    const { data: st } = await db.from("students").select("enrollment_date, created_at").eq("id", studentId).maybeSingle();
    const row = st as { enrollment_date: string | null; created_at: string } | null;
    const joined = row?.enrollment_date ?? row?.created_at?.slice(0, 10) ?? new Date().toISOString().slice(0, 10);
    const t = term as unknown as { start_date: string; end_date: string };
    proRate = remainingTermDays(t, joined);
  }

  const assignments = Array.from(owed.entries()).map(([fee_structure_id, { amount, category }]) => {
    let due = withSiblingDiscount(amount, category, younger, settings.siblingDiscountPct);
    if (proRate) due = Math.round((due * proRate.days) / proRate.total * 100) / 100;
    return {
      student_id: studentId,
      fee_structure_id,
      term_id: termId,
      amount_after_discount: due,
      is_opted_in: true,
      pro_rated_days: proRate ? proRate.days : null,
    };
  });

  const { data, error } = await db
    .from("fee_assignments")
    .upsert(assignments, {
      onConflict: "student_id,fee_structure_id,term_id",
      ignoreDuplicates: true,
    })
    .select("id");

  if (error) return { count: 0, termId };
  return { count: data?.length ?? 0, termId };
}
