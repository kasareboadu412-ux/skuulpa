import { NextResponse } from "next/server";
import { isSchoolAdmin, requireStaff, type StaffAuthContext } from "./auth-guard";
import { myTeacherId } from "./school-refs";
import { getServiceClient } from "./supabase-server";

// Messages between parents and school. Part of the parent portal, so no plan
// check here: they stay on when a plan ends and stop only when the school is
// suspended (requireStaff and verifyParentOwnsStudent refuse then).

export const MAX_MESSAGE = 2000;
const THREAD = `id, school_id, student_id, teacher_id, parent_user_id, parent_phone, last_body, last_at, parent_unread, staff_unread,
  student:students(first_name, last_name, status, class_id, parent_user_id, class:class_id(name)), teacher:teachers(first_name, last_name)`;

export interface Thread {
  id: string; school_id: string; student_id: string; teacher_id: string | null;
  parent_user_id: string; parent_phone: string;
  last_body: string | null; last_at: string; parent_unread: boolean; staff_unread: boolean;
  student: { first_name: string; last_name: string; status: string; class_id: string | null; parent_user_id: string | null; class: { name: string } | null };
  teacher: { first_name: string; last_name: string } | null;
}
export const fullName = (p: { first_name: string; last_name: string } | null) => (p ? `${p.first_name} ${p.last_name}`.trim() : "");

/** Owners, admins and teachers. Accountants have no part in these. */
export async function requireMessagingStaff(): Promise<(StaffAuthContext & { teacherId: string | null }) | NextResponse> {
  const auth = await requireStaff();
  if (auth instanceof NextResponse) return auth;
  if (!isSchoolAdmin(auth.role) && auth.role !== "teacher") {
    return NextResponse.json({ error: "Only teachers and the school's admins can message parents" }, { status: 403 });
  }
  return { ...auth, teacherId: await myTeacherId(auth.userId, auth.schoolId) };
}

/** The message text, or an error to show. */
export function readMessage(body: unknown): { text: string } | { error: string } {
  const text = typeof body === "string" ? body.trim() : "";
  if (!text) return { error: "Write a message first" };
  if (text.length > MAX_MESSAGE) return { error: `Messages can be up to ${MAX_MESSAGE} characters` };
  return { text };
}

/** The active staff who lead or teach a class, with what they do there. */
export async function teachersOfClass(schoolId: string, classId: string | null): Promise<Array<{ id: string; name: string; detail: string }>> {
  if (!classId) return [];
  const db = getServiceClient();
  const person = "id, first_name, last_name, status, school_id";
  const [cls, subs] = await Promise.all([
    db.from("classes").select(`teacher:teachers(${person})`).eq("id", classId).eq("school_id", schoolId).maybeSingle(),
    db.from("teacher_subject_assignments").select(`teacher:teachers(${person}), subject:subjects(name)`).eq("class_id", classId),
  ]);
  if (cls.error || subs.error) throw new Error("Failed to load the class's teachers");
  type Person = { id: string; first_name: string; last_name: string; status: string; school_id: string };
  const found = new Map<string, { name: string; does: string[] }>();
  const add = (t: Person | null, does: string | undefined) => {
    if (!t || t.status !== "active" || t.school_id !== schoolId) return;
    const entry = found.get(t.id) ?? { name: fullName(t), does: [] };
    if (does) entry.does.push(does);
    found.set(t.id, entry);
  };
  add((cls.data as unknown as { teacher: Person | null } | null)?.teacher ?? null, "Class teacher");
  for (const r of (subs.data ?? []) as unknown as Array<{ teacher: Person | null; subject: { name: string } | null }>) add(r.teacher, r.subject?.name);
  return Array.from(found, ([id, t]) => ({ id, name: t.name, detail: t.does.join(", ") }));
}

/** The classes a teacher leads or teaches a subject in. */
export async function classesOfTeacher(schoolId: string, teacherId: string | null): Promise<string[]> {
  if (!teacherId) return [];
  const db = getServiceClient();
  const [own, subs] = await Promise.all([
    db.from("classes").select("id").eq("school_id", schoolId).eq("teacher_id", teacherId),
    db.from("teacher_subject_assignments").select("class_id").eq("teacher_id", teacherId),
  ]);
  if (own.error || subs.error) throw new Error("Failed to load your classes");
  return Array.from(new Set([...(own.data ?? []).map((c) => c.id as string), ...(subs.data ?? []).map((s) => s.class_id as string)]));
}

export const threads = () => getServiceClient().from("message_threads").select(THREAD);

/** The newest 200 messages, oldest first. Marks them read for the side that opens them. */
export async function openThread(id: string, reader: "parent" | "staff") {
  const db = getServiceClient();
  // First: a message that arrives between these two lines stays unread.
  await db.from("message_threads").update(reader === "parent" ? { parent_unread: false } : { staff_unread: false }).eq("id", id);
  const { data, error } = await db
    .from("messages").select("id, from_parent, sender_name, body, created_at")
    .eq("thread_id", id).order("created_at", { ascending: false }).limit(200);
  if (error) throw new Error(error.message);
  return (data ?? []).reverse();
}

/** The conversation between these people about this child, made if it is their first message. */
export async function findOrMakeThread(key: { school_id: string; student_id: string; teacher_id: string | null; parent_user_id: string; parent_phone: string }): Promise<string> {
  const db = getServiceClient();
  const find = async () => {
    const q = db.from("message_threads").select("id").eq("student_id", key.student_id).eq("parent_user_id", key.parent_user_id);
    const { data } = await (key.teacher_id ? q.eq("teacher_id", key.teacher_id) : q.is("teacher_id", null)).maybeSingle();
    return (data as { id: string } | null)?.id;
  };
  const existing = await find();
  if (existing) return existing;
  const { data, error } = await db.from("message_threads").insert(key).select("id").single();
  if (data) return data.id as string;
  const other = error?.code === "23505" ? await find() : undefined; // made at the same moment
  if (!other) throw new Error(error?.message ?? "Failed to start the conversation");
  return other;
}

export async function addMessage(row: { thread_id: string; from_parent: boolean; sender_user_id: string; sender_name: string | null; body: string }) {
  const { data, error } = await getServiceClient().from("messages").insert(row).select("id, from_parent, sender_name, body, created_at").single();
  if (error) throw new Error(error.message);
  return data;
}
