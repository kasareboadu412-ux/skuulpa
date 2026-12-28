/** Default late-fee date: one month before the term ends (start of its last month). */
export function defaultLateFeeDate(endDate: string): string {
  const [y, m, d] = endDate.split("-").map(Number);
  const prev = new Date(Date.UTC(y, m - 2, 1));
  const lastDay = new Date(Date.UTC(prev.getUTCFullYear(), prev.getUTCMonth() + 1, 0)).getUTCDate();
  prev.setUTCDate(Math.min(d, lastDay));
  return prev.toISOString().slice(0, 10);
}
