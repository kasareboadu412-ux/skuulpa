import { NextResponse } from "next/server";
import { createSupabaseServerClient, getServiceClient } from "@/lib/supabase-server";
import { requireStaff } from "@/lib/auth-guard";

export const runtime = "nodejs";

/**
 * GET /api/teachers/me — return the current teacher's profile, classes, and subjects.
 * Works for any staff role; only teacher rows that match the auth user are returned.
 */
export async function GET() {
  const auth = await requireStaff();
  if (auth instanceof NextResponse) return auth;
  const { userId, schoolId } = auth;

  try {
    const supabase = await createSupabaseServerClient();

    const { data: teacher } = await supabase
      .from("teachers")
      .select("*")
      .eq("user_id", userId)
      .eq("school_id", schoolId)
      .maybeSingle();

    if (!teacher) {
      return NextResponse.json(
        { error: "No teacher profile linked to this account. Ask an administrator to add you." },
        { status: 404 }
      );
    }

    const teacherId = (teacher as { id: string }).id;

    // Classes where this teacher is the class teacher
    const { data: ownedClasses } = await supabase
      .from("classes")
      .select("id, name, sort_order, students(count)")
      .eq("school_id", schoolId)
      .eq("teacher_id", teacherId);

    // Subject assignments
    const { data: subjectAssignments } = await supabase
      .from("teacher_subject_assignments")
      .select("class_id, subject_id, class:classes(id, name), subject:subjects(id, name, code)")
      .eq("teacher_id", teacherId);

    // Today's clock-in record
    const today = new Date().toISOString().split("T")[0];
    const { data: todayAttendance } = await supabase
      .from("teacher_attendance")
      .select("*")
      .eq("teacher_id", teacherId)
      .eq("date", today)
      .maybeSingle();

    // Subjects the teacher can pick per class: every subject for a class they
    // lead (class teachers teach all subjects at basic level), plus the ones
    // assigned to them elsewhere.
    const { data: allSubjects } = await getServiceClient()
      .from("subjects").select("id, name, code").eq("school_id", schoolId).order("name");
    const classSubjects: Record<string, Array<{ id: string; name: string; code: string | null }>> = {};
    for (const c of (ownedClasses ?? []) as Array<{ id: string }>) classSubjects[c.id] = [...(allSubjects ?? [])];
    type SA = { class_id: string; subject: { id: string; name: string; code: string | null } | { id: string; name: string; code: string | null }[] | null };
    for (const a of (subjectAssignments ?? []) as unknown as SA[]) {
      const subj = Array.isArray(a.subject) ? a.subject[0] : a.subject;
      if (!subj) continue;
      const list = (classSubjects[a.class_id] ??= []);
      if (!list.some((x) => x.id === subj.id)) list.push(subj);
    }

    return NextResponse.json({
      data: {
        role: auth.role,
        teacher,
        owned_classes: ownedClasses ?? [],
        subject_assignments: subjectAssignments ?? [],
        class_subjects: classSubjects,
        today_attendance: todayAttendance,
      },
    });
  } catch {
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
