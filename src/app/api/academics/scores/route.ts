import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase-server";
import { requireStaffModule } from "@/lib/auth-guard";
import { canWorkWithClass } from "@/lib/school-refs";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  const auth = await requireStaffModule("academics");
  if (auth instanceof NextResponse) return auth;
  const { schoolId } = auth;

  try {
    const supabase = getServiceClient();
    const { searchParams } = new URL(request.url);
    const assessment_id = searchParams.get("assessment_id");
    const student_id = searchParams.get("student_id");
    const class_id = searchParams.get("class_id");

    let query = supabase
      .from("assessment_scores")
      .select("*, assessment:assessments!inner(id, name, class:classes!inner(id, name, school_id), subject:subjects(*)), student:students(*)")
      .eq("assessment.class.school_id", schoolId)
      .order("created_at", { ascending: false });

    if (assessment_id) query = query.eq("assessment_id", assessment_id);
    if (student_id) query = query.eq("student_id", student_id);
    if (class_id) query = query.eq("assessment.class_id", class_id);

    const { data, error } = await query;
    if (error) return NextResponse.json({ error: "Failed to fetch scores" }, { status: 400 });
    return NextResponse.json({ data });
  } catch {
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

/** Validate one score against the assessment's maximum (blank = not scored). */
function scoreError(score: unknown, max: number): string | null {
  if (score === undefined || score === null || score === "") return null;
  const n = Number(score);
  if (!Number.isFinite(n) || n < 0) return "Scores must be zero or more";
  if (max > 0 && n > max) return `A score of ${n} is above this assessment's maximum of ${max}`;
  return null;
}

/**
 * Pupils whose marks may not be entered here: not in the assessment's class.
 * Someone already marked stays editable after moving to another class.
 */
async function hasOutsider(assessmentId: string, classId: string, schoolId: string, studentIds: string[]): Promise<boolean> {
  const db = getServiceClient();
  const ids = Array.from(new Set(studentIds));
  const [{ data: inClass }, { data: marked }] = await Promise.all([
    db.from("students").select("id").eq("school_id", schoolId).eq("class_id", classId).in("id", ids),
    db.from("assessment_scores").select("student_id").eq("assessment_id", assessmentId).in("student_id", ids),
  ]);
  const ok = new Set([...(inClass ?? []).map((s) => s.id), ...(marked ?? []).map((s) => s.student_id)]);
  return ids.some((id) => !ok.has(id));
}

export async function POST(request: NextRequest) {
  const auth = await requireStaffModule("academics");
  if (auth instanceof NextResponse) return auth;
  const { schoolId } = auth;

  try {
    const supabase = getServiceClient();
    const body = await request.json();

    if (Array.isArray(body.scores)) {
      const { scores, assessment_id } = body;

      if (!assessment_id || !scores || scores.length === 0) {
        return NextResponse.json({ error: "assessment_id and scores array are required" }, { status: 400 });
      }

      // Verify assessment belongs to this school via class
      const { data: assessment } = await supabase
        .from("assessments")
        .select("max_score, class_id, class:classes!inner(school_id)")
        .eq("id", assessment_id)
        .eq("class.school_id", schoolId)
        .maybeSingle();

      if (!assessment) return NextResponse.json({ error: "Assessment not found" }, { status: 404 });

      const classId = (assessment as unknown as { class_id: string }).class_id;
      if (!(await canWorkWithClass(auth, classId))) {
        return NextResponse.json({ error: "You can only enter marks for classes you teach" }, { status: 403 });
      }

      const max = Number((assessment as { max_score: number | null }).max_score ?? 0);
      for (const s of scores as Array<{ student_id?: string; score?: unknown }>) {
        const err = scoreError(s.score, max);
        if (!s.student_id) return NextResponse.json({ error: "Each score needs a student_id" }, { status: 400 });
        if (err) return NextResponse.json({ error: err }, { status: 400 });
      }

      if (await hasOutsider(assessment_id, classId, schoolId, scores.map((s: { student_id: string }) => s.student_id))) {
        return NextResponse.json({ error: "Some of these pupils are not in this class" }, { status: 400 });
      }

      const validatedScores = scores.map((s: { student_id: string; score?: number; remarks?: string }) => ({
        assessment_id,
        student_id: s.student_id,
        score: s.score !== undefined ? s.score : null,
        remarks: s.remarks ?? null,
      }));

      const { data, error } = await supabase
        .from("assessment_scores")
        .upsert(validatedScores, { onConflict: "assessment_id, student_id", ignoreDuplicates: false })
        .select("*, assessment:assessments(*), student:students(*)");

      if (error) return NextResponse.json({ error: "Failed to save scores" }, { status: 400 });
      return NextResponse.json({ data, count: data?.length ?? 0 }, { status: 201 });
    }

    const { assessment_id, student_id, score, remarks } = body;

    if (!assessment_id || !student_id) {
      return NextResponse.json({ error: "assessment_id and student_id are required" }, { status: 400 });
    }

    // Verify assessment belongs to this school
    const { data: assessment } = await supabase
      .from("assessments")
      .select("id, max_score, class_id, class:classes!inner(school_id)")
      .eq("id", assessment_id)
      .eq("class.school_id", schoolId)
      .maybeSingle();

    if (!assessment) return NextResponse.json({ error: "Assessment not found" }, { status: 404 });
    const classId = (assessment as unknown as { class_id: string }).class_id;
    if (!(await canWorkWithClass(auth, classId))) {
      return NextResponse.json({ error: "You can only enter marks for classes you teach" }, { status: 403 });
    }
    if (await hasOutsider(assessment_id, classId, schoolId, [student_id])) {
      return NextResponse.json({ error: "This pupil is not in this class" }, { status: 400 });
    }
    const singleErr = scoreError(score, Number((assessment as { max_score: number | null }).max_score ?? 0));
    if (singleErr) return NextResponse.json({ error: singleErr }, { status: 400 });

    const { data, error } = await supabase
      .from("assessment_scores")
      .upsert(
        [{ assessment_id, student_id, score: score ?? null, remarks: remarks ?? null }],
        { onConflict: "assessment_id, student_id", ignoreDuplicates: false }
      )
      .select("*, assessment:assessments(*), student:students(*)")
      .single();

    if (error) return NextResponse.json({ error: "Failed to save score" }, { status: 400 });
    return NextResponse.json({ data }, { status: 201 });
  } catch {
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
