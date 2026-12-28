import { NextRequest, NextResponse } from "next/server";
import { createSupabaseServerClient } from "@/lib/supabase-server";
import { requireStaffModule, forbidUnlessAdmin } from "@/lib/auth-guard";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  const auth = await requireStaffModule("feeding");
  if (auth instanceof NextResponse) return auth;
  const { schoolId } = auth;

  try {
    const supabase = await createSupabaseServerClient();

    const { data, error } = await supabase
      .from("feeding_plans")
      .select("*")
      .eq("school_id", schoolId)
      .order("name", { ascending: true });

    if (error) return NextResponse.json({ error: "Failed to fetch feeding plans" }, { status: 400 });
    return NextResponse.json({ data });
  } catch {
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const auth = await requireStaffModule("feeding");
  if (auth instanceof NextResponse) return auth;
  const notAdmin = forbidUnlessAdmin(auth);
  if (notAdmin) return notAdmin;
  const { schoolId } = auth;

  try {
    const supabase = await createSupabaseServerClient();
    const body = await request.json();
    if (!String(body.name ?? "").trim() || !(Number(body.daily_rate) > 0)) {
      return NextResponse.json({ error: "Name and a daily rate above zero are required" }, { status: 400 });
    }

    const { data, error } = await supabase
      .from("feeding_plans")
      .insert([{
        name: String(body.name ?? "").trim(),
        description: body.description ?? null,
        daily_rate: Number(body.daily_rate),
        is_active: body.is_active !== false,
        school_id: schoolId,
      }])
      .select("*")
      .single();

    if (error) return NextResponse.json({ error: "Failed to create feeding plan" }, { status: 400 });
    return NextResponse.json({ data }, { status: 201 });
  } catch {
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
