import { NextRequest, NextResponse } from "next/server";
import { requireStaff } from "@/lib/auth-guard";
import { getServiceClient } from "@/lib/supabase-server";
import { homeworkForStaff } from "@/lib/homework-access";
import { asFiles, withLinksMany } from "@/lib/homework-files";
import { myTeacherId } from "@/lib/school-refs";

export const runtime = "nodejs";

interface SubmissionRow {
  id: string;
  student_id: string;
  files: unknown;
  note: string | null;
  submitted_at: string;
  is_late: boolean;
  score: number | null;
  teacher_comment: string | null;
  marked_at: string | null;
}

/**
 * GET /api/homework/:id/submissions
 * Every pupil in the class with their hand-in (if any) and download links.
 */
export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireStaff();
  if (auth instanceof NextResponse) return auth;
  const { id } = await params;
  const found = await homeworkForStaff(auth, id);
  if ("error" in found) return NextResponse.json({ error: found.error }, { status: found.status });
  const { hw } = found;

  const db = getServiceClient();
  const [{ data: students }, { data: subs }] = await Promise.all([
    db.from("students").select("id, first_name, last_name, admission_number")
      .eq("class_id", hw.class_id).eq("school_id", auth.schoolId).eq("status", "active")
      .order("first_name").order("last_name"),
    db.from("homework_submissions")
      .select("id, student_id, files, note, submitted_at, is_late, score, teacher_comment, marked_at")
      .eq("homework_id", id),
  ]);
  const subRows = (subs ?? []) as SubmissionRow[];
  const links = await withLinksMany(db, subRows.map((s) => asFiles(s.files)));
  const byStudent = new Map(subRows.map((s, i) => [s.student_id, { ...s, files: links[i] }]));

  const rows = ((students ?? []) as Array<{ id: string; first_name: string; last_name: string; admission_number: string | null }>)
    .map((st) => ({ student: st, submission: byStudent.get(st.id) ?? null }));

  return NextResponse.json({
    homework: { id: hw.id, title: hw.title, due_date: hw.due_date, max_score: hw.max_score ?? 10 },
    rows,
    summary: { pupils: rows.length, submitted: rows.filter((r) => r.submission).length, marked: rows.filter((r) => r.submission?.marked_at).length },
  });
}

/**
 * PATCH /api/homework/:id/submissions  { student_id, score, comment }
 * Mark a hand-in. Once marked, the parent can no longer replace it.
 */
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireStaff();
  if (auth instanceof NextResponse) return auth;
  const { id } = await params;
  const found = await homeworkForStaff(auth, id);
  if ("error" in found) return NextResponse.json({ error: found.error }, { status: found.status });
  const max = Number(found.hw.max_score ?? 10);

  const body = await request.json().catch(() => ({}));
  const studentId = String(body.student_id ?? "");
  const hasScore = body.score !== null && body.score !== undefined && body.score !== "";
  const score = hasScore ? Number(body.score) : null;
  if (score !== null && (!Number.isFinite(score) || score < 0 || score > max)) {
    return NextResponse.json({ error: `The score must be between 0 and ${max}` }, { status: 400 });
  }
  const comment = String(body.comment ?? "").trim().slice(0, 500) || null;
  if (score === null && !comment) return NextResponse.json({ error: "Give a score or a comment" }, { status: 400 });

  const db = getServiceClient();
  const { data, error } = await db
    .from("homework_submissions")
    .update({ score, teacher_comment: comment, marked_at: new Date().toISOString(), marked_by: await myTeacherId(auth.userId, auth.schoolId) } as never)
    .eq("homework_id", id)
    .eq("student_id", studentId)
    .select("id, score, teacher_comment, marked_at")
    .maybeSingle();
  if (error) return NextResponse.json({ error: "Failed to save the mark" }, { status: 400 });
  if (!data) return NextResponse.json({ error: "This pupil hasn't handed in yet" }, { status: 404 });
  return NextResponse.json({ data });
}
