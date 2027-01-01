import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase-server";
import { requireSchoolAdmin } from "@/lib/auth-guard";
import { resetParentPin } from "@/lib/parent-account";

export const runtime = "nodejs";

/**
 * POST /api/students/[id]/reset-pin
 * Gives the pupil's parent (main contact) a new random PIN and returns it once.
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
    const { data } = await getServiceClient()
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

    const result = await resetParentPin(phone, `Parent of ${student.first_name} ${student.last_name}`, schoolId);
    if ("error" in result) return NextResponse.json({ error: result.error }, { status: result.status });
    return NextResponse.json({ data: { phone, pin: result.pin } });
  } catch {
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
