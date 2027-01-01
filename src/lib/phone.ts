/**
 * Normalize a phone number to digits, keeping a leading "+" if present.
 * Used for the parent's synthetic auth email.
 */
export function normalizeParentPhone(phone: string): string {
  const digits = phone.replace(/\D/g, "");
  return phone.trim().startsWith("+") ? `+${digits}` : digits;
}

/**
 * The ways one Ghana number may have been typed: 024…, 24…, +23324…, 23324….
 * Digits and "+" only, so they are safe inside a PostgREST filter.
 */
export function phoneVariants(phone: string): string[] {
  const typed = normalizeParentPhone(phone);
  const digits = typed.replace("+", "");
  const local = digits.startsWith("233") ? "0" + digits.slice(3) : digits.startsWith("0") ? digits : "0" + digits;
  return Array.from(new Set([typed, local, "+233" + local.slice(1), "233" + local.slice(1)]));
}

/** One spelling per number, for comparing numbers that were typed differently. */
export function phoneKey(phone: string): string {
  const digits = phone.replace(/\D/g, "");
  return digits.startsWith("233") ? "0" + digits.slice(3) : digits.startsWith("0") ? digits : "0" + digits;
}

/** PostgREST `or` filter for pupils who list this number as a contact. */
export function phoneFilter(phone: string): string {
  const list = phoneVariants(phone).map((v) => `"${v}"`).join(",");
  return `parent_primary_phone.in.(${list}),parent_secondary_phone.in.(${list})`;
}
