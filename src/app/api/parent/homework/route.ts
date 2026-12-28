import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase-server";
import { requireParent, verifyParentOwnsStudent } from "@/lib/auth-guard";
import { asFiles, withLinksMany } from "@/lib/homework-files";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  const auth = await requireParent();
  if (auth instanceof NextResponse) return auth;
  const { userId, parentPhone } = auth;

  try {
    const searchParams = request.nextUrl.searchParams;
    const studentId = searchParams.get("studentId");
    const subjectId = searchParams.get("subjectId");

    if (!studentId) return NextResponse.json({ error: "studentId is required" }, { status: 400 });

    if (!await verifyParentOwnsStudent(studentId, userId, parentPhone)) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const supabase = getServiceClient();

    const { data: student } = await supabase.from("students").select("class_id").eq("id", studentId).single();
    const studentClassId = (student as { class_id: string } | null)?.class_id;

    if (!studentClassId) return NextResponse.json({ error: "Student not found or no class assigned" }, { status: 404 });

    let homeworkQuery = supabase
      .from("homework")
      .select("id, title, description, attachments, due_date, max_score, created_at, subject_id, subject:subject_id(id, name, code), teacher:teacher_id(id, first_name, last_name), homework_views(id, parent_phone, viewed_at)")
      .eq("class_id", studentClassId)
      .order("due_date", { ascending: true });

    if (subjectId) homeworkQuery = homeworkQuery.eq("subject_id", subjectId);

    const { data: rawHomework, error: hError } = await homeworkQuery;
    if (hError) return NextResponse.json({ error: hError.message }, { status: 500 });

    // This child's hand-ins, and download links for every file.
    const hwList = (rawHomework ?? []) as Array<Record<string, unknown> & { id: string; attachments: unknown; homework_views: { parent_phone: string }[] | null }>;
    const { data: subs } = hwList.length
      ? await supabase
          .from("homework_submissions")
          .select("homework_id, files, note, submitted_at, is_late, score, teacher_comment, marked_at")
          .eq("student_id", studentId)
          .in("homework_id", hwList.map((h) => h.id))
      : { data: [] };
    const subByHw = new Map(((subs ?? []) as Array<Record<string, unknown> & { homework_id: string; files: unknown }>).map((s) => [s.homework_id, s]));
    const attachmentLinks = await withLinksMany(supabase, hwList.map((h) => asFiles(h.attachments)));
    const submissionLinks = await withLinksMany(supabase, hwList.map((h) => asFiles(subByHw.get(h.id)?.files)));

    const homeworkWithViewStatus = hwList.map((h, i) => {
      const sub = subByHw.get(h.id);
      return {
        ...h,
        homework_views: undefined,
        attachments: attachmentLinks[i],
        submission: sub ? { ...sub, files: submissionLinks[i] } : null,
        viewed: (h.homework_views || []).some((v) => v.parent_phone === parentPhone),
      };
    });

    const subjectIds = [...new Set((rawHomework ?? []).map((h) => (h as { subject_id: string | null }).subject_id).filter((id): id is string => id !== null))];
    const { data: subjects } = await supabase.from("subjects").select("id, name, code").in("id", subjectIds);

    return NextResponse.json({ homework: homeworkWithViewStatus, subjects: subjects || [] });
  } catch (error: unknown) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Internal server error" }, { status: 500 });
  }
}
