import { NextRequest, NextResponse } from "next/server";
import { randomInt } from "crypto";
import { getServiceClient } from "@/lib/supabase-server";
import { isStaffLoginOf, requireSchoolAdmin, resolveRole } from "@/lib/auth-guard";

export const runtime = "nodejs";

function generateTempPassword(): string {
  const chars = "ABCDEFGHJKMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";
  let out = "";
  for (let i = 0; i < 9; i++) out += chars[randomInt(chars.length)];
  return out + "!";
}

/**
 * POST /api/teachers/[id]/reset-password
 * Sets a new temporary password on a staff member's login and returns it
 * once, so the admin can pass it on. The owner's password can only be reset
 * by the owner.
 */
export async function POST(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireSchoolAdmin();
  if (auth instanceof NextResponse) return auth;
  const { schoolId, userId } = auth;

  try {
    const { id } = await params;
    const db = getServiceClient();

    const { data } = await db
      .from("teachers")
      .select("id, user_id, email")
      .eq("id", id)
      .eq("school_id", schoolId)
      .maybeSingle();
    const row = data as { id: string; user_id: string | null; email: string | null } | null;
    if (!row) return NextResponse.json({ error: "Teacher not found" }, { status: 404 });
    if (!row.user_id) {
      return NextResponse.json({ error: "This teacher has no login account." }, { status: 400 });
    }

    const { data: authUser } = await db.auth.admin.getUserById(row.user_id);
    if (!authUser?.user) return NextResponse.json({ error: "Login account not found" }, { status: 404 });
    if (!isStaffLoginOf(authUser.user, schoolId)) {
      return NextResponse.json({ error: "This login doesn't belong to your school's staff." }, { status: 403 });
    }
    if (resolveRole(authUser.user) === "proprietor" && row.user_id !== userId) {
      return NextResponse.json({ error: "Only the school owner can reset the owner's password." }, { status: 403 });
    }

    const password = generateTempPassword();
    const { error } = await db.auth.admin.updateUserById(row.user_id, { password });
    if (error) return NextResponse.json({ error: "Failed to reset password" }, { status: 400 });

    return NextResponse.json({ data: { email: authUser.user.email ?? row.email, temp_password: password } });
  } catch {
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
