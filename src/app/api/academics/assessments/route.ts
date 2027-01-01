import { NextRequest, NextResponse } from "next/server";
import { canWorkWithClass, checkSchoolRefs, myTeacherId, pick } from "@/lib/school-refs";
import { getServiceClient } from "@/lib/supabase-server";
import { fetchAll } from "@/lib/fetch-all";
import { requireStaffModule } from "@/lib/auth-guard";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  const auth = await requireStaffModule("academics");
  if (auth instanceof NextResponse) return auth;
  const { schoolId } = auth;

  try {
    const supabase = getServiceClient();
    const { searchParams } = new URL(request.url);
    const class_id = searchParams.get("class_id");
    const subject_id = searchParams.get("subject_id");
    const term_id = searchParams.get("term_id");
    const type = searchParams.get("type");

    let query = supabase
      .from("assessments")
      .select("*, class:classes!inner(id, name, school_id), subject:subjects(*), term:terms(*), assessment_scores(count)")
      .eq("class.school_id", schoolId)
      .order("date", { ascending: false })
      .order("id");

    if (class_id) query = query.eq("class_id", class_id);
    if (subject_id) query = query.eq("subject_id", subject_id);
    if (term_id) query = query.eq("term_id", term_id);
    if (type) query = query.eq("type", type);

    const { data, error } = await fetchAll((from, to) => query.range(from, to));
    if (error) return NextResponse.json({ error: "Failed to fetch assessments" }, { status: 400 });
    return NextResponse.json({ data });
  } catch {
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const auth = await requireStaffModule("academics");
  if (auth instanceof NextResponse) return auth;
  const { schoolId } = auth;

  try {
    const supabase = getServiceClient();
    const body = await request.json();
    const { class_id } = body;

    if (!class_id) return NextResponse.json({ error: "class_id is required" }, { status: 400 });

    const { data: classRow } = await supabase
      .from("classes")
      .select("id")
      .eq("id", class_id)
      .eq("school_id", schoolId)
      .maybeSingle();

    if (!classRow) return NextResponse.json({ error: "Class not found" }, { status: 404 });
    if (!(await canWorkWithClass(auth, class_id))) {
      return NextResponse.json({ error: "You can only do this for classes you teach" }, { status: 403 });
    }

    const refError = await checkSchoolRefs(schoolId, body);
    if (refError) return NextResponse.json({ error: refError }, { status: 404 });
    if (!String(body.name ?? "").trim()) return NextResponse.json({ error: "Name is required" }, { status: 400 });
    if (!["quiz", "test", "homework", "project", "exam"].includes(body.type)) {
      return NextResponse.json({ error: "Invalid assessment type" }, { status: 400 });
    }
    if (!(Number(body.max_score) > 0)) {
      return NextResponse.json({ error: "Maximum score must be more than zero" }, { status: 400 });
    }

    const row = {
      ...pick(body, ["name", "type", "subject_id", "term_id", "max_score", "date"]),
      class_id,
      teacher_id: await myTeacherId(auth.userId, schoolId),
    };

    const { data, error } = await supabase
      .from("assessments")
      .insert([row])
      .select("*, class:classes(*), subject:subjects(*), term:terms(*)")
      .single();

    if (error) return NextResponse.json({ error: "Failed to create assessment" }, { status: 400 });
    return NextResponse.json({ data }, { status: 201 });
  } catch {
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
