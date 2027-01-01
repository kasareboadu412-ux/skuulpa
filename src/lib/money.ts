/** Far above any real school payment, far below what the database can hold. */
const MAX_AMOUNT = 10_000_000;

/**
 * Read an amount of cedis from a request, rounded to the pesewa. Null when it
 * isn't a usable amount: not a number (the database would store NaN and ruin
 * every total), negative, or absurdly large.
 */
export function parseAmount(value: unknown, opts: { allowZero?: boolean } = {}): number | null {
  if (typeof value !== "number" && (typeof value !== "string" || !value.trim())) return null;
  const n = Math.round(Number(value) * 100) / 100;
  if (!Number.isFinite(n) || n > MAX_AMOUNT) return null;
  return n > 0 || (opts.allowZero && n === 0) ? n : null;
}
