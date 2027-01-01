import { NextRequest, NextResponse } from "next/server";
import { canWorkWithClass, checkSchoolRefs, myTeacherId, pick } from "@/lib/school-refs";
import { getServiceClient } from "@/lib/supabase-server";
import { asFiles, withLinksMany } from "@/lib/homework-files";
import { requireStaff } from "@/lib/auth-guard";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  const auth = await requireStaff();
  if (auth instanceof NextResponse) return auth;
  const { schoolId } = auth;

  try {
    const supabase = getServiceClient();
    const { searchParams } = new URL(request.url);
    const class_id = searchParams.get("class_id");
    const subject_id = searchParams.get("subject_id");
    const teacher_id = searchParams.get("teacher_id");
    const due_before = searchParams.get("due_before");
    const due_after = searchParams.get("due_after");
    const page = parseInt(searchParams.get("page") ?? "1");
    const limit = parseInt(searchParams.get("limit") ?? "50");
    const offset = (page - 1) * limit;

    let query = supabase
      .from("homework")
      .select("*, class:classes!inner(id, name, school_id), subject:subjects(*), teacher:teachers(*), homework_views(count)", { count: "exact" })
      .eq("class.school_id", schoolId)
      .order("created_at", { ascending: false });

    if (class_id) query = query.eq("class_id", class_id);
    if (subject_id) query = query.eq("subject_id", subject_id);
    if (teacher_id) query = query.eq("teacher_id", teacher_id);
    if (due_before) query = query.lte("due_date", due_before);
    if (due_after) query = query.gte("due_date", due_after);

    const { data, error, count } = await query.range(offset, offset + limit - 1);
    if (error) return NextResponse.json({ error: "Failed to fetch homework" }, { status: 400 });

    // Download links for the teacher's files, and how many pupils have handed in
    // (hand-ins are read on the server only).
    const db = getServiceClient();
    const rows = (data ?? []) as Array<Record<string, unknown> & { id: string; attachments: unknown }>;
    const links = await withLinksMany(db, rows.map((h) => asFiles(h.attachments)));
    const handedIn = new Map<string, number>();
    if (rows.length) {
      const { data: subs } = await db.from("homework_submissions").select("homework_id").in("homework_id", rows.map((h) => h.id));
      for (const s of (subs ?? []) as Array<{ homework_id: string }>) handedIn.set(s.homework_id, (handedIn.get(s.homework_id) ?? 0) + 1);
    }
    const withFiles = rows.map((h, i) => ({ ...h, attachments: links[i], homework_submissions: [{ count: handedIn.get(h.id) ?? 0 }] }));
    return NextResponse.json({ data: withFiles, pagination: { page, limit, total: count ?? 0 } });
  } catch {
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const auth = await requireStaff();
  if (auth instanceof NextResponse) return auth;
  const { schoolId } = auth;

  try {
    const supabase = getServiceClient();
    const body = await request.json();
    const { class_id } = body;

    if (!class_id) return NextResponse.json({ error: "class_id is required" }, { status: 400 });

    // Verify class belongs to this school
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
    if (!String(body.title ?? "").trim()) {
      return NextResponse.json({ error: "Title is required" }, { status: 400 });
    }

    if (body.max_score !== undefined && body.max_score !== null && body.max_score !== "") {
      const m = Number(body.max_score);
      if (!Number.isFinite(m) || m <= 0 || m > 1000) return NextResponse.json({ error: "Marked out of must be a number above 0" }, { status: 400 });
      body.max_score = m;
    } else {
      delete body.max_score;
    }

    const row = {
      ...pick(body, ["title", "description", "subject_id", "due_date", "max_score"]),
      class_id,
      teacher_id: await myTeacherId(auth.userId, schoolId),
    };

    const { data, error } = await supabase
      .from("homework")
      .insert([row])
      .select("*, class:classes(*), subject:subjects(*), teacher:teachers(*)")
      .single();

    if (error) return NextResponse.json({ error: "Failed to create homework" }, { status: 400 });
    return NextResponse.json({ data }, { status: 201 });
  } catch {
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
