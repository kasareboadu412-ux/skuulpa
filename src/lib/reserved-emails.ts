import { getServiceClient } from "./supabase-server";

/**
 * Super admin access is decided by email, and parent logins use made-up
 * addresses. Nobody may open an ordinary account on either: whoever held it
 * would become the platform owner, or the parent.
 */
export async function isReservedEmail(email: string): Promise<boolean> {
  const e = email.trim().toLowerCase();
  if (/@(?:skuulr|skooly)\.parent$/.test(e)) return true;
  if (e === (process.env.SUPER_ADMIN_EMAIL ?? "").trim().toLowerCase()) return true;
  const { data, error } = await getServiceClient().from("super_admins").select("id").eq("email", e).maybeSingle();
  if (error) throw error;
  return !!data;
}
