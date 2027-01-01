import { NextRequest, NextResponse } from "next/server";
import { isSchoolAdmin } from "@/lib/auth-guard";
import { fetchAll } from "@/lib/fetch-all";
import { addMessage, classesOfTeacher, findOrMakeThread, fullName, readMessage, requireMessagingStaff, threads, type Thread } from "@/lib/messages";
import { getServiceClient } from "@/lib/supabase-server";

export const runtime = "nodejs";

/** Whose conversations: a teacher's own; for owners and admins also the office's. */
const mine = (auth: { role: string; teacherId: string | null }) => {
  const own = `teacher_id.eq.${auth.teacherId ?? "00000000-0000-0000-0000-000000000000"}`;
  return isSchoolAdmin(auth.role) ? `teacher_id.is.null,${own}` : own;
};

/**
 * GET /api/messages            conversations with parents, newest first
 * GET /api/messages?unread=1   how many have something new
 * GET /api/messages?pupils=1   pupils whose parent this person may write to
 */
export async function GET(request: NextRequest) {
  const auth = await requireMessagingStaff();
  if (auth instanceof NextResponse) return auth;
  const { searchParams } = request.nextUrl;
  const db = getServiceClient();
  const admin = isSchoolAdmin(auth.role);
  try {
    if (searchParams.get("unread")) {
      const { count, error } = await db.from("message_threads").select("id", { count: "exact", head: true })
        .eq("school_id", auth.schoolId).eq("staff_unread", true).or(mine(auth));
      if (error) throw error;
      return NextResponse.json({ unread: count ?? 0 });
    }

    const classIds = await classesOfTeacher(auth.schoolId, auth.teacherId);
    if (searchParams.get("pupils")) {
      if (!admin && classIds.length === 0) return NextResponse.json({ pupils: [] });
      let q = db.from("students").select("id, first_name, last_name, class:class_id(name)")
        .eq("school_id", auth.schoolId).eq("status", "active").not("parent_user_id", "is", null);
      if (!admin) q = q.in("class_id", classIds);
      q = q.order("first_name").order("id");
      const { data, error } = await fetchAll((from, to) => q.range(from, to));
      if (error) throw error;
      return NextResponse.json({
        pupils: (data as unknown as Array<{ id: string; first_name: string; last_name: string; class: { name: string } | null }>)
          .map((s) => ({ id: s.id, name: fullName(s), class: s.class?.name ?? "No class" })),
      });
    }

    const { data, error } = await threads().eq("school_id", auth.schoolId).or(mine(auth)).order("last_at", { ascending: false }).limit(300);
    if (error) throw error;
    return NextResponse.json({
      conversations: (data as unknown as Thread[]).map((t) => ({
        key: t.id,
        // Set on the conversation that "New message" about this pupil continues.
        student_id: t.parent_user_id === t.student.parent_user_id && (!admin || !t.teacher_id) ? t.student_id : undefined,
        thread_id: t.id,
        name: `Parent of ${fullName(t.student)}`,
        detail: [t.student.class?.name ?? "No class", t.parent_phone, admin && (t.teacher_id ? "To you" : "School office")].filter(Boolean).join(" · "),
        last_body: t.last_body, last_at: t.last_at, unread: t.staff_unread,
        can_send: t.student.status === "active" && (admin || (!!t.student.class_id && classIds.includes(t.student.class_id))),
      })),
    });
  } catch {
    return NextResponse.json({ error: "Couldn't load messages" }, { status: 500 });
  }
}

/**
 * POST /api/messages  body: { thread_id, body } to reply, or { student_id, body }
 * to write to a pupil's main parent: from the office for owners and admins,
 * from themselves for a teacher of that pupil's class.
 */
export async function POST(request: NextRequest) {
  const auth = await requireMessagingStaff();
  if (auth instanceof NextResponse) return auth;
  const input = await request.json().catch(() => ({}));
  const message = readMessage(input.body);
  if ("error" in message) return NextResponse.json({ error: message.error }, { status: 400 });
  const admin = isSchoolAdmin(auth.role);
  const db = getServiceClient();
  try {
    let studentId = String(input.student_id ?? "");
    let threadId: string | null = null;
    if (input.thread_id) {
      const { data } = await db.from("message_threads").select("id, student_id")
        .eq("id", String(input.thread_id)).eq("school_id", auth.schoolId).or(mine(auth)).maybeSingle();
      if (!data) return NextResponse.json({ error: "Conversation not found" }, { status: 404 });
      threadId = data.id as string;
      studentId = data.student_id as string;
    }
    if (!studentId) return NextResponse.json({ error: "Choose a pupil" }, { status: 400 });

    const { data: student } = await db.from("students")
      .select("id, class_id, status, parent_user_id, parent_primary_phone").eq("id", studentId).eq("school_id", auth.schoolId).maybeSingle();
    if (!student) return NextResponse.json({ error: "Pupil not found" }, { status: 404 });
    if (student.status !== "active") return NextResponse.json({ error: "This pupil is disabled, so their parent can't read messages" }, { status: 409 });
    if (!admin && !(await classesOfTeacher(auth.schoolId, auth.teacherId)).includes(student.class_id)) {
      return NextResponse.json({ error: "You can only write to parents of classes you teach" }, { status: 403 });
    }
    if (!threadId) {
      if (!student.parent_user_id) return NextResponse.json({ error: "This pupil has no parent login yet" }, { status: 409 });
      threadId = await findOrMakeThread({
        school_id: auth.schoolId, student_id: student.id, teacher_id: admin ? null : auth.teacherId,
        parent_user_id: student.parent_user_id, parent_phone: student.parent_primary_phone,
      });
    }

    const { data: me } = await db.from("teachers").select("first_name, last_name").eq("id", auth.teacherId ?? "").maybeSingle();
    const data = await addMessage({ thread_id: threadId, from_parent: false, sender_user_id: auth.userId, sender_name: fullName(me) || "School", body: message.text });
    return NextResponse.json({ data, thread_id: threadId }, { status: 201 });
  } catch {
    return NextResponse.json({ error: "Your message was not sent. Please try again." }, { status: 500 });
  }
}
