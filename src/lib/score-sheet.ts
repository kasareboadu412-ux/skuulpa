/** Matching what the AI read off a score sheet to pupils. Runs here, so the class list is never sent out. */

export interface SheetPupil { id: string; first_name: string; last_name: string; admission_number: string | null }
export interface SheetRow { name?: unknown; admission_number?: unknown; score?: unknown }
export interface SheetScore { student_id: string; score: number | null; matched_name: string }

const clean = (s: unknown) => String(s ?? "").normalize("NFKD").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const code = (s: unknown) => clean(s).replace(/ /g, "");

/** Letters to change to turn one word into the other. */
function distance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}

/** Every word of the shorter name is found in the other, allowing one misread letter in longer words. */
function sameName(read: string, pupil: string): boolean {
  const [a, b] = [read.split(" ").filter(Boolean), pupil.split(" ").filter(Boolean)];
  const [short, long] = a.length <= b.length ? [a, [...b]] : [b, [...a]];
  if (short.length < 2) return false;
  return short.every((w) => {
    const at = long.findIndex((x) => x === w || (w.length >= 4 && x.length >= 4 && distance(w, x) <= 1));
    if (at < 0) return false;
    long.splice(at, 1);
    return true;
  });
}

/**
 * Rows that fit exactly one pupil. A row that fits nobody or several, or a
 * pupil that two rows claim, is counted in `unmatched` for the teacher to type.
 */
export function matchSheet(rows: SheetRow[], roster: SheetPupil[], max: number): { scores: SheetScore[]; unmatched: string[] } {
  const found = new Map<string, SheetScore[]>();
  const unmatched: string[] = [];
  for (const row of rows) {
    const number = code(row.admission_number);
    const name = clean(row.name);
    let hits = number ? roster.filter((p) => code(p.admission_number) === number) : [];
    if (hits.length !== 1 && name) {
      hits = roster.filter((p) => clean(`${p.first_name} ${p.last_name}`) === name);
      if (hits.length === 0) hits = roster.filter((p) => sameName(name, clean(`${p.first_name} ${p.last_name}`)));
    }
    const label = String(row.name || row.admission_number || "").slice(0, 100);
    if (hits.length !== 1) { if (label) unmatched.push(label); continue; }
    const n = row.score === null || row.score === undefined || row.score === "" ? NaN : Number(row.score);
    const score = Number.isFinite(n) && n >= 0 && n <= max ? n : null;
    found.set(hits[0].id, [...(found.get(hits[0].id) ?? []), { student_id: hits[0].id, score, matched_name: label }]);
  }
  const scores: SheetScore[] = [];
  for (const list of found.values()) {
    if (list.length === 1) scores.push(list[0]);
    else unmatched.push(...list.map((s) => s.matched_name));
  }
  return { scores, unmatched };
}
