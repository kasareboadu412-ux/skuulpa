import { getServiceClient } from "./supabase-server";
import { balances } from "./fee-deadlines";
import { fetchAll } from "./fetch-all";
import { normalizePhone, type MomoRow } from "./momo-parse";

type Db = ReturnType<typeof getServiceClient>;

export interface MatchStudent {
  id: string;
  name: string;
  class_name: string | null;
  admission_number: string | null;
  balance: number;
}

export interface Allocation {
  student_id: string;
  amount: number;
}

export interface RowMatch {
  row: number;
  /** high: record without a second look. check: probably right, look first. none: pick a child. */
  confidence: "high" | "check" | "none";
  reason: string;
  /** Suggested split of the payment (one entry unless the reference names several siblings). */
  allocations: Allocation[];
  /** Children the bursar can choose from, best first. */
  candidates: MatchStudent[];
  /** Set when this MoMo transaction is already recorded. */
  duplicate: string | null;
}

interface StudentRow {
  id: string;
  first_name: string;
  last_name: string;
  admission_number: string | null;
  parent_primary_phone: string | null;
  parent_secondary_phone: string | null;
  class: { name: string } | { name: string }[] | null;
}

function words(s: string): string[] {
  return s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter((w) => w.length > 1);
}

/** Levenshtein distance, stopping early once it passes `max`. */
function distance(a: string, b: string, max = 2): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      rowMin = Math.min(rowMin, cur[j]);
    }
    if (rowMin > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}

/** 2 = exact word, 1 = close spelling (Kwame/Kwamey), 0 = absent. */
function wordHit(name: string, refWords: string[]): number {
  const n = name.toLowerCase();
  if (refWords.includes(n)) return 2;
  if (n.length >= 4 && refWords.some((w) => w.length >= 4 && distance(n, w, n.length >= 7 ? 2 : 1) <= (n.length >= 7 ? 2 : 1))) return 1;
  return 0;
}

function nameScore(s: StudentRow, refWords: string[], refText: string): number {
  if (s.admission_number && refText.replace(/\s/g, "").toLowerCase().includes(s.admission_number.replace(/\s/g, "").toLowerCase())) return 100;
  const firsts = words(s.first_name);
  const lasts = words(s.last_name);
  const f = Math.max(0, ...firsts.map((w) => wordHit(w, refWords)));
  const l = Math.max(0, ...lasts.map((w) => wordHit(w, refWords)));
  if (f === 2 && l === 2) return 90;
  if (f && l) return 80;
  if (f === 2) return 45;
  if (l === 2) return 30;
  if (f || l) return 20;
  return 0;
}

const className = (s: StudentRow) => (Array.isArray(s.class) ? s.class[0]?.name : s.class?.name) ?? null;

/** Split in proportion to what each child owes (equally when nobody owes); pennies go to the last. */
function splitByBalance(ids: string[], amount: number, bal: Map<string, number>): Allocation[] {
  const owes = ids.map((id) => Math.max(0, bal.get(id) ?? 0));
  const total = owes.reduce((a, b) => a + b, 0);
  const out: Allocation[] = [];
  let left = Math.round(amount * 100) / 100;
  ids.forEach((id, i) => {
    const share = i === ids.length - 1 ? left : Math.round(amount * (total > 0 ? owes[i] / total : 1 / ids.length) * 100) / 100;
    if (share > 0) out.push({ student_id: id, amount: share });
    left = Math.round((left - share) * 100) / 100;
  });
  return out.length ? out : [{ student_id: ids[0], amount }];
}

/** Match each MoMo row to the child (or siblings) it pays for. */
export async function matchMomoRows(db: Db, schoolId: string, rows: MomoRow[]): Promise<RowMatch[]> {
  const { data: students, error } = await fetchAll<StudentRow>((from, to) => db
    .from("students")
    .select("id, first_name, last_name, admission_number, parent_primary_phone, parent_secondary_phone, class:classes(name)")
    .eq("school_id", schoolId)
    .eq("status", "active")
    .order("id")
    .range(from, to));
  if (error) throw new Error(error.message);
  const bal = await balances(db, students.map((s) => s.id));
  const toMatch = (s: StudentRow): MatchStudent => ({
    id: s.id,
    name: `${s.first_name} ${s.last_name}`,
    class_name: className(s),
    admission_number: s.admission_number,
    balance: bal.get(s.id) ?? 0,
  });

  // Transactions already recorded (by MoMo transaction ID).
  const ids = [...new Set(rows.map((r) => r.transaction_id).filter(Boolean))];
  const seen = new Map<string, string>();
  for (let i = 0; i < ids.length; i += 200) {
    const chunk = ids.slice(i, i + 200);
    // Payments typed in by hand keep the MoMo ID in momo_reference.
    for (const column of ["transaction_id", "momo_reference"] as const) {
      const { data: hits } = await db
        .from("fee_payments")
        .select("transaction_id, momo_reference, receipt_number, student:students!inner(school_id, first_name, last_name)")
        .in(column, chunk)
        .eq("student.school_id", schoolId)
        .neq("status", "failed");
      for (const h of (hits ?? []) as unknown as Array<{ transaction_id: string; momo_reference: string; receipt_number: string | null; student: { first_name: string; last_name: string } | { first_name: string; last_name: string }[] }>) {
        const st = Array.isArray(h.student) ? h.student[0] : h.student;
        seen.set(h[column], `Already recorded for ${st?.first_name ?? ""} ${st?.last_name ?? ""}${h.receipt_number ? ` (${h.receipt_number})` : ""}`.trim());
      }
    }
  }
  const inThisImport = new Set<string>();

  return rows.map((r) => {
    let duplicate = r.transaction_id ? seen.get(r.transaction_id) ?? null : null;
    if (!duplicate && r.transaction_id) {
      if (inThisImport.has(r.transaction_id)) duplicate = "Appears twice in this import";
      inThisImport.add(r.transaction_id);
    }

    const refWords = words(r.reference);
    const phone = normalizePhone(r.sender_phone);
    const family = phone
      ? students.filter((s) => normalizePhone(s.parent_primary_phone) === phone || normalizePhone(s.parent_secondary_phone) === phone)
      : [];
    const familyIds = new Set(family.map((s) => s.id));
    // The sender's own name sometimes carries the family name (KWAME BOATENG paying for Yaw Boateng).
    const senderWords = words(r.sender_name);

    const scored = students
      .map((s) => {
        const ns = refWords.length ? nameScore(s, refWords, r.reference) : 0;
        let score = ns;
        if (familyIds.has(s.id)) score += ns >= 80 ? 10 : ns > 0 ? 40 : family.length === 1 ? 50 : 25;
        else if (ns > 0 && ns < 80 && senderWords.length && words(s.last_name).some((w) => senderWords.includes(w))) score += 15;
        return { s, score, ns };
      })
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score || (bal.get(b.s.id) ?? 0) - (bal.get(a.s.id) ?? 0));

    const candidates = scored.slice(0, 6).map((x) => toMatch(x.s));
    for (const s of family) if (!candidates.some((c) => c.id === s.id)) candidates.push(toMatch(s));

    const top = scored[0];
    if (!top || top.score < 40) {
      return { row: r.row, confidence: "none" as const, reason: r.reference ? `No child named "${r.reference}"` : "No reference given", allocations: [], candidates, duplicate };
    }

    // Several children named in full (siblings paid together): split by what each owes.
    const strong = scored.filter((x) => x.score >= 80);
    if (strong.length > 1) {
      const lastNames = new Set(strong.map((x) => x.s.last_name.toLowerCase()));
      const sameFamily = lastNames.size === 1 || strong.every((x) => familyIds.has(x.s.id));
      const named = strong.filter((x) => x.score >= 90 || familyIds.has(x.s.id));
      if (sameFamily && named.length > 1 && named.length === strong.length) {
        return {
          row: r.row,
          confidence: "check" as const,
          reason: `Names ${named.length} children; split by what each owes`,
          allocations: splitByBalance(named.map((x) => x.s.id), r.amount, bal),
          candidates,
          duplicate,
        };
      }
      if (strong[0].score === strong[1].score) {
        return { row: r.row, confidence: "none" as const, reason: `More than one child called "${r.reference}"`, allocations: [], candidates, duplicate };
      }
    }

    const second = scored[1];
    const clearWinner = !second || top.score - second.score >= 15;
    const why =
      top.score >= 100 ? "Student ID in the reference"
      : familyIds.has(top.s.id) && top.score >= 90 ? "Name in reference and parent's phone"
      : top.score >= 90 ? "Full name in reference"
      : familyIds.has(top.s.id) && top.ns === 0 ? (refWords.length ? `Parent's phone number (reference "${r.reference}" didn't match)` : "Parent's phone number (no reference)")
      : familyIds.has(top.s.id) ? "Parent's phone and part of the name"
      : "Close spelling of the name";
    const confidence = top.score >= 90 && clearWinner ? "high" : clearWinner ? "check" : "none";
    return {
      row: r.row,
      confidence,
      reason: clearWinner ? why : `Could be ${candidates.slice(0, 2).map((c) => c.name).join(" or ")}`,
      allocations: confidence === "none" ? [] : [{ student_id: top.s.id, amount: r.amount }],
      candidates,
      duplicate,
    };
  });
}
