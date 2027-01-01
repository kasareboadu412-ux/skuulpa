import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { createSupabaseServerClient, getCurrentUser, getServiceClient } from "@/lib/supabase-server";
import { requireStaff } from "@/lib/auth-guard";

export const runtime = "nodejs";

/**
 * POST /api/auth/password  body: { current_password, new_password }
 * Owners and staff replace their own password. Other devices are signed out;
 * this one stays signed in. Parents have a PIN instead: see /api/parent/pin.
 */
export async function POST(request: NextRequest) {
  const auth = await requireStaff();
  if (auth instanceof NextResponse) return auth;

  try {
    const body = await request.json().catch(() => ({}));
    const current = typeof body.current_password === "string" ? body.current_password : "";
    const next = typeof body.new_password === "string" ? body.new_password : "";
    if (!current) return NextResponse.json({ error: "Enter your current password" }, { status: 400 });
    if (next.trim().length < 8) return NextResponse.json({ error: "Your new password must be at least 8 characters" }, { status: 400 });
    // The login service ignores or refuses anything past 72 bytes.
    if (Buffer.byteLength(next) > 72) return NextResponse.json({ error: "Your new password is too long" }, { status: 400 });
    if (next === current) return NextResponse.json({ error: "Choose a password that is different from the current one" }, { status: 400 });

    const email = (await getCurrentUser())?.email;
    if (!email) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    if (next.toLowerCase() === email.toLowerCase()) return NextResponse.json({ error: "That password is too easy to guess. Choose another." }, { status: 400 });

    const check = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { error: wrong } = await check.auth.signInWithPassword({ email, password: current });
    if (wrong) {
      return wrong.code === "invalid_credentials"
        ? NextResponse.json({ error: "Your current password is not correct" }, { status: 400 })
        : NextResponse.json({ error: "Couldn't check your password. Please try again in a minute." }, { status: 503 });
    }

    const { error } = await getServiceClient().auth.admin.updateUserById(auth.userId, { password: next });
    if (error) {
      return error.code === "weak_password"
        ? NextResponse.json({ error: "That password is too easy to guess. Choose another." }, { status: 400 })
        : NextResponse.json({ error: "Failed to change password" }, { status: 500 });
    }

    // Changing it ended every session, this one included: start a new one.
    const supabase = await createSupabaseServerClient();
    const { error: signInError } = await supabase.auth.signInWithPassword({ email, password: next });
    return NextResponse.json({ data: { changed: true, signed_in: !signInError } });
  } catch {
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
