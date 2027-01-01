import { NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase-server";
import { requireStaff } from "@/lib/auth-guard";
import { hideSchoolSecrets } from "@/lib/school-refs";

export const runtime = "nodejs";

export async function GET() {
  const auth = await requireStaff();
  if (auth instanceof NextResponse) return auth;
  const { schoolId, role } = auth;

  try {
    const supabase = getServiceClient();
    const { data, error } = await supabase
      .from("schools")
      .select("*")
      .eq("id", schoolId)
      .single();

    if (error || !data) return NextResponse.json({ error: "School not found" }, { status: 404 });

    return NextResponse.json({ data: hideSchoolSecrets(data, role) });
  } catch {
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
