import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase-server";
import { isStaffLoginOf, requireSuperAdmin, resolveRole } from "@/lib/auth-guard";
import { generateTempPassword } from "@/lib/temp-password";

export const runtime = "nodejs";

/**
 * POST /api/super-admin/schools/[id]/reset-owner-password
 * For an owner who forgot their password: nobody inside the school may reset
 * it. Returns the temporary password once.
 */
export async function POST(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireSuperAdmin();
  if (auth instanceof NextResponse) return auth;

  try {
    const { id } = await params;
    const db = getServiceClient();
    const { data: staff, error } = await db
      .from("teachers").select("user_id").eq("school_id", id).not("user_id", "is", null).order("created_at", { ascending: true });
    if (error) return NextResponse.json({ error: "Failed to load the school's staff" }, { status: 400 });

    for (const row of staff as Array<{ user_id: string }>) {
      const { data } = await db.auth.admin.getUserById(row.user_id);
      const user = data?.user;
      if (!user || resolveRole(user) !== "proprietor" || !isStaffLoginOf(user, id)) continue;
      const password = generateTempPassword();
      const { error: resetError } = await db.auth.admin.updateUserById(user.id, { password });
      if (resetError) return NextResponse.json({ error: "Failed to reset password" }, { status: 400 });
      return NextResponse.json({ data: { email: user.email, temp_password: password } });
    }
    return NextResponse.json({ error: "This school has no owner login" }, { status: 404 });
  } catch {
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
