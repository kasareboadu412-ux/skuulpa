import { NextRequest, NextResponse } from "next/server";
import { isSchoolClosed, parentChildrenFilter, requireParent, verifyParentOwnsStudent } from "@/lib/auth-guard";
import { addMessage, findOrMakeThread, fullName, readMessage, teachersOfClass, threads, type Thread } from "@/lib/messages";
import { getServiceClient } from "@/lib/supabase-server";

export const runtime = "nodejs";

const OFFICE = "office";

/** This parent's children that have something new, leaving out closed schools and disabled pupils. */
async function childrenWithNews(userId: string, parentPhone: string) {
  const db = getServiceClient();
  const { data: rows, error } = await db.from("message_threads").select("student_id").eq("parent_user_id", userId).eq("parent_unread", true);
  if (error) throw error;
  if (!rows?.length) return { count: 0, children: [] };
  const { data, error: failed } = await db.from("students").select("id, first_name, school:schools(status)")
    .in("id", rows.map((r) => r.student_id)).eq("status", "active").or(parentChildrenFilter(userId, parentPhone));
  if (failed) throw failed;
  const children = ((data ?? []) as unknown as Array<{ id: string; first_name: string; school: { status: string | null } | null }>)
    .filter((c) => !isSchoolClosed(c.school)).map((c) => ({ id: c.id, name: c.first_name }));
  return { count: rows.filter((r) => children.some((c) => c.id === r.student_id)).length, children };
}

/**
 * GET /api/parent/messages?studentId=  who this parent can write to about the
 *                                      child, with the conversations so far
 * GET /api/parent/messages?unread=1    how many conversations have something new
 */
export async function GET(request: NextRequest) {
  const auth = await requireParent();
  if (auth instanceof NextResponse) return auth;
  const { userId, parentPhone } = auth;
  const { searchParams } = request.nextUrl;
  try {
    const news = await childrenWithNews(userId, parentPhone);
    if (searchParams.get("unread")) return NextResponse.json({ unread: news.count });

    const studentId = searchParams.get("studentId");
    if (!studentId) return NextResponse.json({ error: "studentId is required" }, { status: 400 });
    if (!(await verifyParentOwnsStudent(studentId, userId, parentPhone))) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

    const { data: child } = await getServiceClient().from("students").select("school_id, class_id").eq("id", studentId).single();
    const [teachers, { data, error }] = await Promise.all([
      teachersOfClass(child!.school_id, child!.class_id),
      threads().eq("parent_user_id", userId).eq("student_id", studentId),
    ]);
    if (error) throw error;
    const existing = data as unknown as Thread[];
    const row = (to: string, name: string, detail: string, t: Thread | undefined, can_send: boolean) => ({
      key: to, to, name, detail, can_send,
      thread_id: t?.id ?? null, last_body: t?.last_body ?? null, last_at: t?.last_at ?? null, unread: t?.parent_unread ?? false,
    });
    const conversations = [
      row(OFFICE, "School office", "The owner and admins", existing.find((t) => !t.teacher_id), true),
      ...teachers.map((t) => row(t.id, t.name, t.detail, existing.find((x) => x.teacher_id === t.id), true)),
      // Teachers who no longer teach this child: the history stays readable.
      ...existing.filter((t) => t.teacher_id && !teachers.some((x) => x.id === t.teacher_id))
        .map((t) => row(t.teacher_id!, fullName(t.teacher), "No longer teaches this class", t, false)),
    ];
    return NextResponse.json({ conversations, other_children: news.children.filter((c) => c.id !== studentId) });
  } catch {
    return NextResponse.json({ error: "Couldn't load messages" }, { status: 500 });
  }
}

/** POST /api/parent/messages  body: { student_id, to: "office" | teacher id, body } */
export async function POST(request: NextRequest) {
  const auth = await requireParent();
  if (auth instanceof NextResponse) return auth;
  const { userId, parentPhone } = auth;
  const input = await request.json().catch(() => ({}));
  const studentId = String(input.student_id ?? "");
  const to = String(input.to ?? "");
  const message = readMessage(input.body);
  if ("error" in message) return NextResponse.json({ error: message.error }, { status: 400 });
  if (!studentId || !to) return NextResponse.json({ error: "Choose who to write to" }, { status: 400 });
  try {
    if (!(await verifyParentOwnsStudent(studentId, userId, parentPhone))) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    const { data: child } = await getServiceClient().from("students").select("school_id, class_id").eq("id", studentId).single();
    if (to !== OFFICE && !(await teachersOfClass(child!.school_id, child!.class_id)).some((t) => t.id === to)) {
      return NextResponse.json({ error: "You can only write to your child's own teachers or the school office" }, { status: 403 });
    }
    const threadId = await findOrMakeThread({
      school_id: child!.school_id, student_id: studentId, teacher_id: to === OFFICE ? null : to, parent_user_id: userId, parent_phone: parentPhone,
    });
    const data = await addMessage({ thread_id: threadId, from_parent: true, sender_user_id: userId, sender_name: null, body: message.text });
    return NextResponse.json({ data, thread_id: threadId }, { status: 201 });
  } catch {
    return NextResponse.json({ error: "Your message was not sent. Please try again." }, { status: 500 });
  }
}
