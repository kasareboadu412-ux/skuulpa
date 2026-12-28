import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase-server";
import { requireSchoolAdmin } from "@/lib/auth-guard";

export const runtime = "nodejs";

/** PATCH /api/subjects/[id] — rename, or change code / core flag. */
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireSchoolAdmin();
  if (auth instanceof NextResponse) return auth;

  try {
    const { id } = await params;
    const body = await request.json();
    const update: Record<string, unknown> = {};
    if (body.name !== undefined) {
      const name = String(body.name).trim();
      if (!name) return NextResponse.json({ error: "Subject name is required" }, { status: 400 });
      update.name = name;
    }
    if (body.code !== undefined) update.code = String(body.code ?? "").trim() || null;
    if (body.is_core !== undefined) update.is_core = !!body.is_core;

    const { data, error } = await getServiceClient()
      .from("subjects")
      .update(update)
      .eq("id", id)
      .eq("school_id", auth.schoolId)
      .select("id, name, code, is_core")
      .maybeSingle();
    if (error) return NextResponse.json({ error: "Failed to update subject" }, { status: 400 });
    if (!data) return NextResponse.json({ error: "Subject not found" }, { status: 404 });
    return NextResponse.json({ data });
  } catch {
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

/**
 * DELETE /api/subjects/[id]
 * Refused once the subject has assessments, homework or schemes, so past
 * scores and report cards keep their subject.
 */
export async function DELETE(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireSchoolAdmin();
  if (auth instanceof NextResponse) return auth;

  try {
    const { id } = await params;
    const db = getServiceClient();
    const { data: subject } = await db
      .from("subjects").select("id, name").eq("id", id).eq("school_id", auth.schoolId).maybeSingle();
    if (!subject) return NextResponse.json({ error: "Subject not found" }, { status: 404 });

    for (const table of ["assessments", "homework", "schemes_of_work"]) {
      const { count } = await db.from(table).select("id", { count: "exact", head: true }).eq("subject_id", id);
      if ((count ?? 0) > 0) {
        return NextResponse.json(
          { error: `${(subject as { name: string }).name} is already used in ${table === "schemes_of_work" ? "schemes of work" : table}, so it can't be deleted.` },
          { status: 409 }
        );
      }
    }

    await db.from("teacher_subject_assignments").delete().eq("subject_id", id);
    const { error } = await db.from("subjects").delete().eq("id", id);
    if (error) return NextResponse.json({ error: "Failed to delete subject" }, { status: 400 });
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
