import { getServiceClient } from "./supabase-server";
import { canWorkWithClass } from "./school-refs";
import type { StaffAuthContext } from "./auth-guard";

export interface HomeworkRow {
  id: string;
  class_id: string;
  title: string;
  due_date: string | null;
  max_score: number | null;
  attachments: unknown;
}

/**
 * The homework, if it belongs to this school and the staff member may manage
 * it (admins: any class; teachers: classes they teach).
 */
export async function homeworkForStaff(
  auth: StaffAuthContext,
  homeworkId: string
): Promise<{ hw: HomeworkRow } | { error: string; status: number }> {
  const db = getServiceClient();
  const { data } = await db
    .from("homework")
    .select("id, class_id, title, due_date, max_score, attachments, class:classes!inner(school_id)")
    .eq("id", homeworkId)
    .eq("class.school_id", auth.schoolId)
    .maybeSingle();
  if (!data) return { error: "Homework not found", status: 404 };
  const hw = data as unknown as HomeworkRow;
  if (!(await canWorkWithClass(auth, hw.class_id))) return { error: "You don't teach this class", status: 403 };
  return { hw };
}
