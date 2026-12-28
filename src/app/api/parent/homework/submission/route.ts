import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase-server";
import { requireParent, verifyParentOwnsStudent, type ParentAuthContext } from "@/lib/auth-guard";
import { parseFileMetas, pruneFolder, signUploads, submissionFolder, verifyUploaded, withLinks } from "@/lib/homework-files";

export const runtime = "nodejs";

type Db = ReturnType<typeof getServiceClient>;

/** The homework, if it is set for this parent's child's class, and the child's school. */
async function checkAccess(db: Db, auth: ParentAuthContext, homeworkId: string, studentId: string) {
  if (!homeworkId || !studentId) return { error: "homeworkId and studentId are required", status: 400 } as const;
  if (!(await verifyParentOwnsStudent(studentId, auth.userId, auth.parentPhone))) return { error: "Forbidden", status: 403 } as const;
  const { data: student } = await db.from("students").select("class_id, school_id").eq("id", studentId).maybeSingle();
  const { data: hw } = await db.from("homework").select("id, class_id, due_date").eq("id", homeworkId).maybeSingle();
  const st = student as { class_id: string | null; school_id: string } | null;
  const h = hw as { id: string; class_id: string; due_date: string | null } | null;
  if (!st || !h || st.class_id !== h.class_id) return { error: "Homework not found", status: 404 } as const;

  const { data: existing } = await db
    .from("homework_submissions").select("id, marked_at").eq("homework_id", homeworkId).eq("student_id", studentId).maybeSingle();
  if ((existing as { marked_at: string | null } | null)?.marked_at) {
    return { error: "The teacher has already marked this work, so it can't be replaced", status: 409 } as const;
  }
  return { schoolId: st.school_id, dueDate: h.due_date };
}

/**
 * POST /api/parent/homework/submission  { homeworkId, studentId, files: [{ name, size, type }] }
 * Upload slots for the child's finished work.
 */
export async function POST(request: NextRequest) {
  const auth = await requireParent();
  if (auth instanceof NextResponse) return auth;
  const body = await request.json().catch(() => ({}));
  const db = getServiceClient();
  const access = await checkAccess(db, auth, String(body.homeworkId ?? ""), String(body.studentId ?? ""));
  if ("error" in access) return NextResponse.json({ error: access.error }, { status: access.status });

  const parsed = parseFileMetas(body.files);
  if ("error" in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const signed = await signUploads(db, submissionFolder(access.schoolId, body.homeworkId, body.studentId), parsed.files);
  if ("error" in signed) return NextResponse.json({ error: signed.error }, { status: 500 });
  return NextResponse.json({ uploads: signed.uploads });
}

/**
 * PUT /api/parent/homework/submission  { homeworkId, studentId, files: [{ path, name }], note }
 * Hand in (or hand in again). The previous hand-in's files are deleted.
 */
export async function PUT(request: NextRequest) {
  const auth = await requireParent();
  if (auth instanceof NextResponse) return auth;
  const body = await request.json().catch(() => ({}));
  const homeworkId = String(body.homeworkId ?? "");
  const studentId = String(body.studentId ?? "");
  const db = getServiceClient();
  const access = await checkAccess(db, auth, homeworkId, studentId);
  if ("error" in access) return NextResponse.json({ error: access.error }, { status: access.status });

  const folder = submissionFolder(access.schoolId, homeworkId, studentId);
  const checked = await verifyUploaded(db, folder, body.files);
  if ("error" in checked) return NextResponse.json({ error: checked.error }, { status: 400 });
  if (checked.files.length === 0) return NextResponse.json({ error: "Add a photo or file of the work" }, { status: 400 });

  const now = new Date();
  const today = now.toISOString().slice(0, 10); // Ghana is on UTC
  const row = {
    homework_id: homeworkId,
    student_id: studentId,
    files: checked.files,
    note: String(body.note ?? "").trim().slice(0, 500) || null,
    submitted_at: now.toISOString(),
    submitted_by_phone: auth.parentPhone,
    is_late: !!access.dueDate && today > access.dueDate,
  };
  const { data, error } = await db
    .from("homework_submissions")
    .upsert(row as never, { onConflict: "homework_id,student_id" })
    .select("id, note, submitted_at, is_late, score, teacher_comment, marked_at")
    .single();
  if (error) return NextResponse.json({ error: "Failed to hand in the work" }, { status: 400 });

  // Earlier hand-ins (and any upload that was never saved) are removed.
  await pruneFolder(db, folder, checked.files);

  // Handing in counts as having seen the homework.
  await db.from("homework_views").upsert(
    { homework_id: homeworkId, parent_phone: auth.parentPhone, viewed_at: now.toISOString() } as never,
    { onConflict: "homework_id,parent_phone", ignoreDuplicates: true }
  );

  return NextResponse.json({ submission: { ...(data as object), files: await withLinks(db, checked.files) } });
}
