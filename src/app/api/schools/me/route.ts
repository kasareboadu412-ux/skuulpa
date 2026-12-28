import { NextResponse } from "next/server";
import { createSupabaseServerClient } from "@/lib/supabase-server";
import { requireStaff, isSchoolAdmin } from "@/lib/auth-guard";

export const runtime = "nodejs";

export async function GET() {
  const auth = await requireStaff();
  if (auth instanceof NextResponse) return auth;
  const { schoolId, role } = auth;

  try {
    const supabase = await createSupabaseServerClient();
    const { data, error } = await supabase
      .from("schools")
      .select("*")
      .eq("id", schoolId)
      .single();

    if (error || !data) return NextResponse.json({ error: "School not found" }, { status: 404 });

    // Secrets and payroll stay with school admins.
    if (!isSchoolAdmin(role)) {
      const settings = { ...((data.settings as Record<string, unknown> | null) ?? {}) };
      delete settings.arkesel_api_key;
      delete settings.payroll_staff;
      return NextResponse.json({ data: { ...data, settings } });
    }
    return NextResponse.json({ data });
  } catch {
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
