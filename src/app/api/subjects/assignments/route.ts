import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase-server";
import { requireStaff, requireSchoolAdmin } from "@/lib/auth-guard";

export const runtime = "nodejs";

/** GET /api/subjects/assignments?class_id= — who teaches each subject. */
export async function GET(request: NextRequest) {
  const auth = await requireStaff();
  if (auth instanceof NextResponse) return auth;

  const classId = new URL(request.url).searchParams.get("class_id");
  let query = getServiceClient()
    .from("teacher_subject_assignments")
    .select("id, class_id, subject_id, teacher_id, class:classes!inner(id, name, school_id), teacher:teachers(id, first_name, last_name)")
    .eq("class.school_id", auth.schoolId);
  if (classId) query = query.eq("class_id", classId);

  const { data, error } = await query;
  if (error) return NextResponse.json({ error: "Failed to load assignments" }, { status: 400 });
  return NextResponse.json({ data });
}

/**
 * PUT /api/subjects/assignments
 * Body: { class_id, subject_id, teacher_id | null }
 * Sets (or clears, with null) the one teacher for a subject in a class.
 */
export async function PUT(request: NextRequest) {
  const auth = await requireSchoolAdmin();
  if (auth instanceof NextResponse) return auth;
  const { schoolId } = auth;

  try {
    const { class_id, subject_id, teacher_id } = await request.json();
    if (!class_id || !subject_id) {
      return NextResponse.json({ error: "class_id and subject_id are required" }, { status: 400 });
    }
    const db = getServiceClient();

    const [{ data: cls }, { data: subj }] = await Promise.all([
      db.from("classes").select("id").eq("id", class_id).eq("school_id", schoolId).maybeSingle(),
      db.from("subjects").select("id").eq("id", subject_id).eq("school_id", schoolId).maybeSingle(),
    ]);
    if (!cls) return NextResponse.json({ error: "Class not found" }, { status: 404 });
    if (!subj) return NextResponse.json({ error: "Subject not found" }, { status: 404 });

    if (teacher_id) {
      const { data: t } = await db
        .from("teachers").select("id, status").eq("id", teacher_id).eq("school_id", schoolId).maybeSingle();
      if (!t) return NextResponse.json({ error: "Teacher not found" }, { status: 404 });
      if ((t as { status: string | null }).status !== "active") {
        return NextResponse.json({ error: "Only active staff can be assigned" }, { status: 400 });
      }
    }

    await db.from("teacher_subject_assignments").delete().eq("class_id", class_id).eq("subject_id", subject_id);
    if (teacher_id) {
      const { error } = await db.from("teacher_subject_assignments").insert({ class_id, subject_id, teacher_id });
      if (error) return NextResponse.json({ error: "Failed to save assignment" }, { status: 400 });
    }
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
