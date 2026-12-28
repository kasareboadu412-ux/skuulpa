import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase-server";
import { requireParent, verifyParentOwnsStudent } from "@/lib/auth-guard";

export const runtime = "nodejs";

/**
 * GET /api/parent/announcements?studentId=
 * Recent messages the school sent to all parents, to this child's class, or
 * about this child (from Messaging). Newest first.
 */
export async function GET(request: NextRequest) {
  const auth = await requireParent();
  if (auth instanceof NextResponse) return auth;
  const { userId, parentPhone } = auth;

  const studentId = request.nextUrl.searchParams.get("studentId");
  if (!studentId) return NextResponse.json({ error: "studentId is required" }, { status: 400 });
  if (!(await verifyParentOwnsStudent(studentId, userId, parentPhone))) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const db = getServiceClient();
  const { data: student } = await db.from("students").select("school_id, class_id").eq("id", studentId).maybeSingle();
  const st = student as { school_id: string | null; class_id: string | null } | null;
  if (!st?.school_id) return NextResponse.json({ announcements: [] });

  const targets = ["all_parents", studentId, ...(st.class_id ? [st.class_id] : [])];
  const { data, error } = await db
    .from("whatsapp_broadcasts")
    .select("id, message_text, target, sent_at")
    .eq("school_id", st.school_id)
    .in("target", targets)
    .in("status", ["sent", "partial"])
    .order("sent_at", { ascending: false })
    .limit(5);
  if (error) return NextResponse.json({ error: "Couldn't load announcements" }, { status: 500 });

  return NextResponse.json({
    announcements: (data ?? []).map((a) => ({
      id: a.id,
      message: a.message_text,
      sent_at: a.sent_at,
      audience: a.target === "all_parents" ? "school" : a.target === studentId ? "child" : "class",
    })),
  });
}
