/**
 * Take the school's next free admission number: <SHORTCODE>-<YEAR>-<NNNN>.
 * The database hands them out one at a time, so no two pupils share one.
 */
export async function generateAdmissionNumber(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: any,
  schoolId: string
): Promise<string> {
  const { data, error } = await db.rpc("next_admission_number", { p_school: schoolId });
  if (error || !data) throw new Error(`Couldn't get an admission number: ${error?.message ?? "no answer"}`);
  return data as string;
}
