import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase-server";
import { requireStaff, requireSchoolAdmin, requireSuperAdmin } from "@/lib/auth-guard";
import { hideSchoolSecrets } from "@/lib/school-refs";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const id = searchParams.get("id");
  const short_code = searchParams.get("short_code");

  // Listing all schools is super-admin only
  if (!id && !short_code) {
    const superAuth = await requireSuperAdmin();
    if (superAuth instanceof NextResponse) return superAuth;

    try {
      const supabase = getServiceClient();
      const { data, error } = await supabase.from("schools").select("*").order("name", { ascending: true });
      if (error) return NextResponse.json({ error: "Failed to fetch schools" }, { status: 400 });
      return NextResponse.json({ data });
    } catch {
      return NextResponse.json({ error: "Internal server error" }, { status: 500 });
    }
  }

  // Fetching a specific school requires staff auth; scoped to own school
  const auth = await requireStaff();
  if (auth instanceof NextResponse) return auth;
  const { schoolId, role } = auth;

  try {
    const supabase = getServiceClient();

    if (id) {
      if (id !== schoolId) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
      const { data, error } = await supabase
        .from("schools")
        .select("*, academic_years(*, terms(*)), classes(*), subjects(*)")
        .eq("id", id)
        .single();
      if (error || !data) return NextResponse.json({ error: "School not found" }, { status: 404 });
      return NextResponse.json({ data: hideSchoolSecrets(data, role) });
    }

    if (short_code) {
      const { data, error } = await supabase
        .from("schools")
        .select("*, academic_years(*, terms(*)), classes(*), subjects(*)")
        .eq("short_code", short_code)
        .eq("id", schoolId)
        .single();
      if (error || !data) return NextResponse.json({ error: "School not found" }, { status: 404 });
      return NextResponse.json({ data: hideSchoolSecrets(data, role) });
    }
  } catch {
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

const SCHOOL_EDITABLE_FIELDS = ["name", "address", "phone", "email", "logo_url"] as const;

export async function PATCH(request: NextRequest) {
  // School profile/settings are admin-only; teachers must not change them.
  const auth = await requireSchoolAdmin();
  if (auth instanceof NextResponse) return auth;
  const { schoolId } = auth;

  try {
    const body = await request.json();
    const { id } = body;

    if (!id) return NextResponse.json({ error: "id is required" }, { status: 400 });
    if (id !== schoolId) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

    // Never let a school change its own status, plan or short code here.
    const updateData: Record<string, unknown> = { updated_at: new Date().toISOString() };
    for (const k of SCHOOL_EDITABLE_FIELDS) {
      if (body[k] !== undefined) updateData[k] = body[k];
    }

    const db = getServiceClient();
    if (body.settings && typeof body.settings === "object" && !Array.isArray(body.settings)) {
      // Merge rather than replace, so a stale settings form cannot wipe keys
      // saved elsewhere (payroll profiles, SMS credentials, GPS fence…).
      // payroll_staff is owned by /api/payroll and never taken from here.
      const incoming: Record<string, unknown> = { ...(body.settings as Record<string, unknown>) };
      delete incoming.payroll_staff;
      const { data: current } = await db.from("schools").select("settings").eq("id", schoolId).maybeSingle();
      updateData.settings = {
        ...((current?.settings as Record<string, unknown> | null) ?? {}),
        ...incoming,
      };
    }

    const { data, error } = await db
      .from("schools")
      .update(updateData)
      .eq("id", schoolId)
      .select("*")
      .single();

    if (error) return NextResponse.json({ error: "Failed to update school" }, { status: 400 });
    return NextResponse.json({ data });
  } catch {
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
