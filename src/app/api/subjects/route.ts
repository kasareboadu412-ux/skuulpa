import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase-server";
import { requireStaff, requireSchoolAdmin } from "@/lib/auth-guard";
import { GES_BASIC_SUBJECTS } from "@/lib/subjects";

export const runtime = "nodejs";


/** GET /api/subjects — the school's subjects, A–Z. */
export async function GET() {
  const auth = await requireStaff();
  if (auth instanceof NextResponse) return auth;

  const { data, error } = await getServiceClient()
    .from("subjects")
    .select("id, name, code, is_core")
    .eq("school_id", auth.schoolId)
    .order("name");
  if (error) return NextResponse.json({ error: "Failed to load subjects" }, { status: 400 });
  return NextResponse.json({ data });
}

/**
 * POST /api/subjects
 * Body: { name, code?, is_core? }  — add one subject
 *   or  { standard: true }          — add any missing GES basic subjects
 */
export async function POST(request: NextRequest) {
  const auth = await requireSchoolAdmin();
  if (auth instanceof NextResponse) return auth;
  const { schoolId } = auth;

  try {
    const body = await request.json();
    const db = getServiceClient();
    const { data: existing } = await db.from("subjects").select("name").eq("school_id", schoolId);
    const have = new Set((existing ?? []).map((s: { name: string }) => s.name.trim().toLowerCase()));

    if (body.standard) {
      const rows = GES_BASIC_SUBJECTS.filter((n) => !have.has(n.toLowerCase())).map((name) => ({
        school_id: schoolId,
        name,
        is_core: true,
      }));
      if (rows.length === 0) return NextResponse.json({ data: [], count: 0 }, { status: 201 });
      const { data, error } = await db.from("subjects").insert(rows).select("id, name, code, is_core");
      if (error) return NextResponse.json({ error: "Failed to add subjects" }, { status: 400 });
      return NextResponse.json({ data, count: data?.length ?? 0 }, { status: 201 });
    }

    const name = String(body.name ?? "").trim();
    if (!name) return NextResponse.json({ error: "Subject name is required" }, { status: 400 });
    if (have.has(name.toLowerCase())) {
      return NextResponse.json({ error: `${name} already exists` }, { status: 409 });
    }
    const { data, error } = await db
      .from("subjects")
      .insert({
        school_id: schoolId,
        name,
        code: typeof body.code === "string" && body.code.trim() ? body.code.trim() : null,
        is_core: body.is_core !== false,
      })
      .select("id, name, code, is_core")
      .single();
    if (error) return NextResponse.json({ error: "Failed to add subject" }, { status: 400 });
    return NextResponse.json({ data }, { status: 201 });
  } catch {
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
