import { randomInt } from "crypto";
import { getServiceClient } from "./supabase-server";
import { resolveRole } from "./auth-guard";
import { normalizeParentPhone, phoneFilter, phoneVariants } from "./phone";

/**
 * Result of ensuring a parent login account exists.
 *
 * - `userId`  — the Supabase Auth user id for the parent (null if it could not
 *               be resolved or the phone was invalid).
 * - `pin`     — the parent's login PIN, ONLY returned when a brand-new account
 *               was just created. For reused/existing accounts it is null
 *               because the PIN is not stored; staff can reset it.
 * - `created` — true when a new auth account was provisioned this call.
 */
export interface ParentProvisionResult {
  userId: string | null;
  pin: string | null;
  created: boolean;
  error?: string;
}

export { normalizeParentPhone, phoneVariants };

/** Whether a parent login was made for this phone number. */
function isLoginFor(email: string | null | undefined, phone: string): boolean {
  const m = email?.match(/^parent_(.+)@(?:skuulr|skooly)\.parent$/i);
  return !!m && phoneVariants(phone).includes(normalizeParentPhone(m[1]));
}

/**
 * The auth password stored for a parent PIN.
 *
 * Supabase Auth rejects passwords shorter than 6 characters by default, so a
 * bare PIN is not the password. Parents still type only their PIN; the server
 * maps it to this value. The oldest accounts used the bare PIN, which the login
 * route still accepts.
 */
export function parentPinPassword(pin: string): string {
  return `skuulr-pin:${pin}`;
}

/** A random 6-digit PIN: nothing about it can be worked out from the phone number. */
export function generateParentPin(): string {
  return String(randomInt(1_000_000)).padStart(6, "0");
}

/**
 * Ensure a parent login account exists for the given phone number.
 *
 * Parents log in with phone + PIN. Under the hood each parent is a Supabase
 * Auth user keyed by a synthetic email `parent_<phone>@skuulr.parent`, with the
 * PIN stored as their password and `{ role: "parent" }` in user metadata.
 *
 * This is idempotent:
 *  - If another student already references the account of this phone, we reuse
 *    it (multi-child families share one login). A match on someone's second
 *    contact number is not enough: that student's login is the other parent's.
 *  - Otherwise a new account is created with a random PIN, which is returned so staff can share it with the parent.
 */
export async function ensureParentAccount(
  phone: string | null | undefined,
  name: string
): Promise<ParentProvisionResult> {
  const normalized = phone ? normalizeParentPhone(phone) : "";
  // A valid Ghana mobile number has at least 10 digits; skip junk/empty values.
  if (normalized.replace(/\D/g, "").length < 10) {
    return { userId: null, pin: null, created: false };
  }

  const db = getServiceClient();

  // ── Reuse an existing parent account for this phone (e.g. siblings) ──
  const { data: siblings } = await db
    .from("students")
    .select("parent_user_id")
    .in("parent_primary_phone", phoneVariants(normalized))
    .not("parent_user_id", "is", null)
    .limit(20);

  const candidates = new Set((siblings ?? []).map((s) => (s as { parent_user_id: string }).parent_user_id));
  for (const id of candidates) {
    const { data: u } = await db.auth.admin.getUserById(id);
    if (u?.user && resolveRole(u.user) === "parent" && isLoginFor(u.user.email, normalized)) {
      return { userId: id, pin: null, created: false };
    }
  }

  // ── Create a fresh parent auth account ──
  const email = `parent_${normalized}@skuulr.parent`;
  const pin = generateParentPin();

  const create = () =>
    db.auth.admin.createUser({
      email,
      password: parentPinPassword(pin),
      email_confirm: true,
      user_metadata: { role: "parent", name, phone: normalized },
      app_metadata: { role: "parent", pin_temporary: true },
    });
  let { data, error } = await create();

  if (error && error.message.toLowerCase().includes("already")) {
    // The login exists but no student points to it (e.g. the child was
    // removed). generateLink is the admin API's lookup by email; it sends nothing.
    const { data: link } = await db.auth.admin.generateLink({ type: "magiclink", email });
    const found = link?.user;
    if (found && resolveRole(found) === "parent") {
      return { userId: found.id, pin: null, created: false };
    }
    if (found && !resolveRole(found)) {
      // Not made by us: someone signed up on this parent's address from
      // outside to be handed their children. Remove it and start clean.
      await db.auth.admin.deleteUser(found.id);
      ({ data, error } = await create());
    }
  }

  if (error || !data?.user) {
    return { userId: null, pin: null, created: false, error: error?.message };
  }

  return { userId: data.user.id, pin, created: true };
}

/**
 * Give the parent with this phone number (as a pupil's main contact) a new
 * random PIN, creating their login if they never had one.
 *
 * With `schoolId`, it is refused when the login also opens another school's
 * pupils: whoever holds the PIN can read their records.
 */
export async function resetParentPin(
  phone: string,
  name: string,
  schoolId?: string
): Promise<{ pin: string } | { error: string; status: number }> {
  const db = getServiceClient();
  const failed = { error: "Failed to reset PIN", status: 500 };

  const refuse = async (filter: string) => {
    if (!schoolId) return null;
    const { data, error } = await db
      .from("students").select("id").neq("school_id", schoolId).eq("status", "active").or(filter).limit(1);
    if (error) return failed;
    return data.length
      ? { error: "This parent also has a child at another school, so only Skuulr support can reset their PIN.", status: 409 }
      : null;
  };

  const byPhone = await refuse(phoneFilter(phone));
  if (byPhone) return byPhone;

  const account = await ensureParentAccount(phone, name);
  if (!account.userId) return failed;

  let pin = account.pin;
  if (!pin) {
    const byLogin = await refuse(`parent_user_id.eq.${account.userId}`);
    if (byLogin) return byLogin;
    pin = generateParentPin();
    const { error } = await db.auth.admin.updateUserById(account.userId, {
      password: parentPinPassword(pin),
      app_metadata: { role: "parent", pin_temporary: true },
    });
    if (error) return failed;
  }

  // Sign-in finds the login through the family's pupils, so point all of them
  // at it: some may have no login yet, or another parent's.
  let link = db.from("students").update({ parent_user_id: account.userId }).in("parent_primary_phone", phoneVariants(phone));
  if (schoolId) link = link.eq("school_id", schoolId);
  const { error: linkError } = await link;
  return linkError ? failed : { pin };
}
