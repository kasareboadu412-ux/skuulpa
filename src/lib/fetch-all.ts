/**
 * The database API returns at most 1,000 rows per request, so a school-wide
 * list (fee lines, payments, scores …) gets cut off silently once a school
 * passes that. fetchAll asks for one page at a time until it has every row.
 *
 * `page(from, to)` must build a fresh query each call, with a stable order
 * (end it with .order("id")) so no row is skipped or repeated between pages.
 */
type PageResult<T> = PromiseLike<{ data: T[] | null; error: { message: string } | null }>;

export async function fetchAll<T>(
  page: (from: number, to: number) => PageResult<T>,
  size = 1000
): Promise<{ data: T[]; error: { message: string } | null }> {
  const rows: T[] = [];
  for (let from = 0; ; from += size) {
    const { data, error } = await page(from, from + size - 1);
    if (error) return { data: rows, error };
    rows.push(...(data ?? []));
    if (!data || data.length < size) return { data: rows, error: null };
  }
}
