import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase-server";
import { requireSchoolAdmin } from "@/lib/auth-guard";
import { ensureParentAccount, generateParentPin, parentPinPassword, phoneVariants } from "@/lib/parent-account";

export const runtime = "nodejs";

/**
 * POST /api/students/[id]/reset-pin
 * Gives the pupil's parent (main contact) a new random PIN and returns it once,
 * creating their login if they never had one. Refused when that login also
 * opens another school's pupils: whoever holds the PIN can read their records.
 */
export async function POST(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireSchoolAdmin();
  if (auth instanceof NextResponse) return auth;
  const { schoolId } = auth;

  try {
    const { id } = await params;
    const db = getServiceClient();

    const { data } = await db
      .from("students")
      .select("first_name, last_name, parent_primary_phone")
      .eq("id", id)
      .eq("school_id", schoolId)
      .maybeSingle();
    const student = data as { first_name: string; last_name: string; parent_primary_phone: string | null } | null;
    if (!student) return NextResponse.json({ error: "Student not found" }, { status: 404 });
    const phone = student.parent_primary_phone;
    if (!phone || phone.replace(/\D/g, "").length < 10) {
      return NextResponse.json({ error: "Add a valid parent phone number first." }, { status: 400 });
    }

    const variants = phoneVariants(phone);
    const phones = variants.map((v) => `"${v}"`).join(",");
    /** A response when the login can't be reset from this school, else null. */
    const refuse = async (filter: string) => {
      const { data: elsewhere, error } = await db
        .from("students")
        .select("id")
        .neq("school_id", schoolId)
        .eq("status", "active")
        .or(filter)
        .limit(1);
      if (error) return NextResponse.json({ error: "Failed to reset PIN" }, { status: 500 });
      if (!elsewhere?.length) return null;
      return NextResponse.json(
        { error: "This parent also has a child at another school, so only Skuulr support can reset their PIN." },
        { status: 409 }
      );
    };

    const byPhone = await refuse(`parent_primary_phone.in.(${phones}),parent_secondary_phone.in.(${phones})`);
    if (byPhone) return byPhone;

    const account = await ensureParentAccount(phone, `Parent of ${student.first_name} ${student.last_name}`);
    if (!account.userId) return NextResponse.json({ error: "Failed to reset PIN" }, { status: 500 });

    let pin = account.pin;
    if (!pin) {
      const byLogin = await refuse(`parent_user_id.eq.${account.userId}`);
      if (byLogin) return byLogin;
      pin = generateParentPin();
      const { error } = await db.auth.admin.updateUserById(account.userId, { password: parentPinPassword(pin) });
      if (error) return NextResponse.json({ error: "Failed to reset PIN" }, { status: 500 });
    }

    // Sign-in finds the login through the family's pupils, so point all of
    // them at it: some may have no login yet, or another parent's.
    const { error: linkError } = await db
      .from("students")
      .update({ parent_user_id: account.userId })
      .eq("school_id", schoolId)
      .in("parent_primary_phone", variants);
    if (linkError) return NextResponse.json({ error: "Failed to reset PIN" }, { status: 500 });

    return NextResponse.json({ data: { phone, pin } });
  } catch {
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
