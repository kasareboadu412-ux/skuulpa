import { NextRequest, NextResponse } from "next/server";
import { createSupabaseServerClient } from "@/lib/supabase-server";
import { requireStaff, forbidUnlessAdmin } from "@/lib/auth-guard";

export const runtime = "nodejs";

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireStaff();
  if (auth instanceof NextResponse) return auth;
  const notAdmin = forbidUnlessAdmin(auth);
  if (notAdmin) return notAdmin;
  const { schoolId } = auth;

  try {
    const { id } = await params;
    const body = await request.json();
    const patch: Record<string, unknown> = {};
    for (const k of ["name", "description", "daily_rate", "is_active"]) if (body[k] !== undefined) patch[k] = body[k];
    const supabase = await createSupabaseServerClient();

    const { data, error } = await supabase
      .from("feeding_plans")
      .update(patch)
      .eq("id", id)
      .eq("school_id", schoolId)
      .select("*")
      .single();

    if (error || !data) {
      return NextResponse.json({ error: error?.message ?? "Feeding plan not found" }, { status: 400 });
    }
    return NextResponse.json({ data });
  } catch {
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireStaff();
  if (auth instanceof NextResponse) return auth;
  const notAdmin = forbidUnlessAdmin(auth);
  if (notAdmin) return notAdmin;
  const { schoolId } = auth;

  try {
    const { id } = await params;
    const supabase = await createSupabaseServerClient();

    const { data, error } = await supabase
      .from("feeding_plans")
      .update({ is_active: false })
      .eq("id", id)
      .eq("school_id", schoolId)
      .select("*")
      .single();

    if (error || !data) return NextResponse.json({ error: error?.message ?? "Feeding plan not found" }, { status: 400 });
    return NextResponse.json({ data });
  } catch {
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
