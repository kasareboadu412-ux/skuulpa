import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase-server";

export const runtime = "nodejs";

/**
 * POST /api/super-admin/bootstrap
 *
 * One-time / break-glass way to grant super-admin access without touching the
 * database directly. Gated by the SUPER_ADMIN_BOOTSTRAP_SECRET env var.
 *
 * Body: { email: string, name?: string, secret: string, password?: string }
 *
 * With `password`, the login account is created when there isn't one yet (an
 * existing account is left as it is). Ordinary registration refuses these
 * emails, so this is the only way to open a super admin's login.
 * After this succeeds, that user signs in via Staff Login and is routed to
 * /super-admin.
 */
export async function POST(request: NextRequest) {
  const secretEnv = process.env.SUPER_ADMIN_BOOTSTRAP_SECRET;
  if (!secretEnv) {
    return NextResponse.json(
      { error: "Bootstrap is disabled. Set SUPER_ADMIN_BOOTSTRAP_SECRET to enable it." },
      { status: 501 }
    );
  }

  try {
    const { email, name, secret, password } = await request.json();

    if (secret !== secretEnv) {
      return NextResponse.json({ error: "Invalid secret" }, { status: 403 });
    }
    if (!email || typeof email !== "string" || !email.includes("@")) {
      return NextResponse.json({ error: "A valid email is required" }, { status: 400 });
    }

    const emailStr = email.trim().toLowerCase();
    const db = getServiceClient();

    let accountCreated = false;
    if (password !== undefined) {
      if (typeof password !== "string" || password.length < 12) {
        return NextResponse.json({ error: "Choose a password of at least 12 characters" }, { status: 400 });
      }
      const { error: createError } = await db.auth.admin.createUser({
        email: emailStr,
        password,
        email_confirm: true,
        app_metadata: { role: "super_admin" },
        user_metadata: { name: (name as string)?.trim() || emailStr },
      });
      if (createError && !createError.message.toLowerCase().includes("already")) {
        return NextResponse.json({ error: createError.message }, { status: 400 });
      }
      accountCreated = !createError;
    }

    // Already a super admin?
    const { data: existing } = await db
      .from("super_admins")
      .select("id")
      .eq("email", emailStr)
      .maybeSingle();

    if (existing) {
      return NextResponse.json({ data: { email: emailStr, already: true, account_created: accountCreated }, message: "Already a super admin." });
    }

    const { error } = await db
      .from("super_admins")
      .insert({ email: emailStr, name: (name as string)?.trim() || emailStr, role: "super_admin" });

    if (error) return NextResponse.json({ error: error.message }, { status: 400 });

    return NextResponse.json({
      data: { email: emailStr, account_created: accountCreated },
      message: "Super-admin granted. Sign in via Staff Login with this email.",
    });
  } catch {
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
