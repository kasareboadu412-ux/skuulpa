import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase-server";
import { requireSchoolAdmin, verifyClassBelongsToSchool } from "@/lib/auth-guard";
import { checkSchoolRefs } from "@/lib/school-refs";

export const runtime = "nodejs";

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireSchoolAdmin();
  if (auth instanceof NextResponse) return auth;
  const { schoolId } = auth;

  try {
    const { id } = await params;
    const body = await request.json();
    const supabase = getServiceClient();

    const patch: Record<string, unknown> = { ...body };
    for (const k of ["school_id", "id", "created_at"]) delete patch[k];
    if (patch.teacher_id) {
      const { data: t } = await supabase
        .from("teachers").select("id").eq("id", patch.teacher_id).eq("school_id", schoolId).maybeSingle();
      if (!t) return NextResponse.json({ error: "Teacher not found" }, { status: 404 });
    }

    const refError = await checkSchoolRefs(schoolId, { academic_year_id: patch.academic_year_id });
    if (refError) return NextResponse.json({ error: refError }, { status: 404 });

    const { data, error } = await supabase
      .from("classes")
      .update(patch)
      .eq("id", id)
      .eq("school_id", schoolId)
      .select("*, academic_year:academic_years(*), teacher:teachers(id, first_name, last_name), students(count)")
      .single();

    if (error || !data) {
      return NextResponse.json({ error: error?.message ?? "Class not found" }, { status: 400 });
    }
    return NextResponse.json({ data });
  } catch {
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireSchoolAdmin();
  if (auth instanceof NextResponse) return auth;
  const { schoolId } = auth;

  try {
    const { id } = await params;
    const supabase = getServiceClient();

    if (!(await verifyClassBelongsToSchool(id, schoolId))) return NextResponse.json({ error: "Class not found" }, { status: 404 });

    const { count: studentCount } = await supabase
      .from("students")
      .select("id", { count: "exact", head: true })
      .eq("class_id", id)
      .eq("school_id", schoolId);

    if ((studentCount ?? 0) > 0) {
      return NextResponse.json(
        { error: `Cannot delete: ${studentCount} student(s) still assigned to this class. Move them first.` },
        { status: 409 }
      );
    }

    // Marks, homework and registers hang off the class: deleting it would delete
    // or orphan them, including those of pupils who have moved on.
    for (const [table, what] of [["assessments", "marks"], ["homework", "homework"], ["schemes_of_work", "schemes of work"], ["attendance_records", "attendance"]]) {
      const { count, error: checkError } = await supabase.from(table).select("id", { count: "exact", head: true }).eq("class_id", id);
      if (checkError) return NextResponse.json({ error: "Failed to check the class's records" }, { status: 400 });
      if (count) {
        return NextResponse.json(
          { error: `Cannot delete: this class has ${what} on record. Rename it instead if you no longer use it.` },
          { status: 409 }
        );
      }
    }

    const { data: deleted, error } = await supabase
      .from("classes")
      .delete()
      .eq("id", id)
      .eq("school_id", schoolId)
      .select("id");

    if (error) return NextResponse.json({ error: error.message }, { status: 400 });
    if (!deleted?.length) return NextResponse.json({ error: "Class not found" }, { status: 404 });
    return NextResponse.json({ data: { id } });
  } catch {
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
