import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { createSupabaseServerClient, getCurrentUser, getServiceClient } from "@/lib/supabase-server";
import { requireParent } from "@/lib/auth-guard";
import { parentPinPassword } from "@/lib/parent-account";
import { phoneKey } from "@/lib/phone";

export const runtime = "nodejs";

/**
 * POST /api/parent/pin  body: { current_pin, new_pin }
 * The parent replaces their PIN with one that no school knows. Other devices
 * are signed out; this one stays signed in.
 */
export async function POST(request: NextRequest) {
  const auth = await requireParent();
  if (auth instanceof NextResponse) return auth;

  try {
    const body = await request.json();
    const current = String(body.current_pin ?? "");
    const next = String(body.new_pin ?? "");
    if (!/^\d{6}$/.test(next)) return NextResponse.json({ error: "Your new PIN must be 6 digits" }, { status: 400 });
    if (next === current) return NextResponse.json({ error: "Choose a PIN that is different from the current one" }, { status: 400 });
    if (/^(\d)\1+$/.test(next) || "01234567890 09876543210".includes(next) || phoneKey(auth.parentPhone).includes(next)) {
      return NextResponse.json({ error: "That PIN is too easy to guess. Choose another." }, { status: 400 });
    }

    const email = (await getCurrentUser())?.email;
    if (!email) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    const check = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    let known = false;
    // The oldest logins store the bare PIN.
    for (const password of [parentPinPassword(current), current]) {
      if (!password || known) continue;
      known = !(await check.auth.signInWithPassword({ email, password })).error;
    }
    if (!known) return NextResponse.json({ error: "Your current PIN is not correct" }, { status: 400 });

    const { error } = await getServiceClient().auth.admin.updateUserById(auth.userId, {
      password: parentPinPassword(next),
      app_metadata: { role: "parent", pin_temporary: false },
    });
    if (error) return NextResponse.json({ error: "Failed to change PIN" }, { status: 500 });

    // Changing it ended every session, this one included: start a new one.
    const supabase = await createSupabaseServerClient();
    const { error: signInError } = await supabase.auth.signInWithPassword({ email, password: parentPinPassword(next) });
    return NextResponse.json({ data: { changed: true, signed_in: !signInError } });
  } catch {
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
