import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase-server";
import { fetchAll } from "@/lib/fetch-all";
import { isSchoolAdmin, requireStaff } from "@/lib/auth-guard";
import { canWorkWithClass } from "@/lib/school-refs";

export const runtime = "nodejs";

const STATUSES = new Set(["present", "absent", "late", "excused", "permission_withdrawn", "left_without_permission"]);

/** Why this register can't be saved, or null. Ghana is on UTC all year. */
function registerError(date: unknown, statuses: unknown[]): string | null {
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return "Enter a valid date";
  if (date > new Date().toISOString().slice(0, 10)) return "Attendance can't be taken for a future date";
  const bad = statuses.find((s) => s !== undefined && s !== null && !STATUSES.has(String(s)));
  return bad === undefined ? null : `"${String(bad)}" is not an attendance status`;
}

export async function GET(request: NextRequest) {
  const auth = await requireStaff();
  if (auth instanceof NextResponse) return auth;
  const { schoolId } = auth;

  try {
    const supabase = getServiceClient();
    const { searchParams } = new URL(request.url);
    const date = searchParams.get("date");
    const date_from = searchParams.get("date_from");
    const date_to = searchParams.get("date_to");
    const class_id = searchParams.get("class_id");
    const student_id = searchParams.get("student_id");
    const status = searchParams.get("status");
    const page = parseInt(searchParams.get("page") ?? "1");
    const limit = parseInt(searchParams.get("limit") ?? "100");
    const offset = (page - 1) * limit;

    let query = supabase
      .from("attendance_records")
      .select("*, student:students!inner(id, first_name, last_name, school_id, class:classes(*)), class:classes(*)", { count: "exact" })
      .eq("student.school_id", schoolId)
      .order("date", { ascending: false })
      .order("id");

    if (date) query = query.eq("date", date);
    if (date_from) query = query.gte("date", date_from);
    if (date_to) query = query.lte("date", date_to);
    if (class_id) query = query.eq("class_id", class_id);
    if (student_id) query = query.eq("student_id", student_id);
    if (status) query = query.eq("status", status);

    // A day's whole register, however many pupils.
    if (date && searchParams.get("all") === "1") {
      const { data, error } = await fetchAll((from, to) => query.range(from, to));
      if (error) return NextResponse.json({ error: "Failed to fetch attendance" }, { status: 400 });
      return NextResponse.json({ data, pagination: { page: 1, limit: data.length, total: data.length } });
    }

    const { data, error, count } = await query.range(offset, offset + limit - 1);
    if (error) return NextResponse.json({ error: "Failed to fetch attendance" }, { status: 400 });
    return NextResponse.json({ data, pagination: { page, limit, total: count ?? 0 } });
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

    if (body.class_id && !body.student_id) {
      const { class_id, date, records } = body;

      if (!class_id || !date) {
        return NextResponse.json({ error: "class_id and date are required for batch attendance" }, { status: 400 });
      }

      const invalid = registerError(date, Array.isArray(records) ? records.map((r: { status?: unknown }) => r?.status) : []);
      if (invalid) return NextResponse.json({ error: invalid }, { status: 400 });

      // Verify class belongs to this school
      const { data: classRow } = await supabase
        .from("classes")
        .select("id")
        .eq("id", class_id)
        .eq("school_id", schoolId)
        .maybeSingle();

      if (!classRow) return NextResponse.json({ error: "Class not found" }, { status: 404 });
      if (!(await canWorkWithClass(auth, class_id))) {
        return NextResponse.json({ error: "You can only take attendance for classes you teach" }, { status: 403 });
      }

      const { data: students } = await supabase
        .from("students")
        .select("id")
        .eq("class_id", class_id)
        .eq("school_id", schoolId)
        .eq("status", "active");

      if (!students || students.length === 0) {
        return NextResponse.json({ error: "No active students found in this class" }, { status: 404 });
      }

      const recordMap = new Map<string, string>();
      if (records && Array.isArray(records)) {
        for (const r of records) recordMap.set(r.student_id, r.status ?? "present");
      }

      const attendanceRecords = students.map((student) => ({
        student_id: student.id,
        class_id,
        date,
        status: recordMap.get(student.id) ?? "present",
        recorded_by: auth.userId,
      }));

      const { data, error } = await supabase
        .from("attendance_records")
        .upsert(attendanceRecords, { onConflict: "student_id, date", ignoreDuplicates: false })
        .select("*, student:students(*), class:classes(*)");

      if (error) return NextResponse.json({ error: "Failed to record attendance" }, { status: 400 });
      return NextResponse.json({ data, count: data?.length ?? 0 }, { status: 201 });
    }

    const { student_id, date, status } = body;

    if (!student_id || !date) {
      return NextResponse.json({ error: "student_id and date are required" }, { status: 400 });
    }

    const invalid = registerError(date, [status]);
    if (invalid) return NextResponse.json({ error: invalid }, { status: 400 });

    // Verify student belongs to this school
    const { data: student } = await supabase
      .from("students")
      .select("id, class_id")
      .eq("id", student_id)
      .eq("school_id", schoolId)
      .maybeSingle();

    if (!student) return NextResponse.json({ error: "Student not found" }, { status: 404 });
    const studentClass = (student as { class_id: string | null }).class_id;
    if (!studentClass ? !isSchoolAdmin(auth.role) : !(await canWorkWithClass(auth, studentClass))) {
      return NextResponse.json({ error: "You can only take attendance for classes you teach" }, { status: 403 });
    }

    const { data, error } = await supabase
      .from("attendance_records")
      .upsert(
        [{ student_id, class_id: studentClass, date, status: status ?? "present", recorded_by: auth.userId }],
        { onConflict: "student_id, date", ignoreDuplicates: false }
      )
      .select("*, student:students(*), class:classes(*)")
      .single();

    if (error) return NextResponse.json({ error: "Failed to record attendance" }, { status: 400 });
    return NextResponse.json({ data }, { status: 201 });
  } catch {
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
