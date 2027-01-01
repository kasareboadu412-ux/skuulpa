import { NextRequest, NextResponse } from "next/server";
import { isSchoolAdmin } from "@/lib/auth-guard";
import { openThread, requireMessagingStaff } from "@/lib/messages";
import { getServiceClient } from "@/lib/supabase-server";

export const runtime = "nodejs";

/** GET /api/messages/[id]: one conversation. Opening it marks it read. */
export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireMessagingStaff();
  if (auth instanceof NextResponse) return auth;
  const { id } = await params;
  const { data } = await getServiceClient().from("message_threads").select("id, teacher_id").eq("id", id).eq("school_id", auth.schoolId).maybeSingle();
  const allowed = data && (data.teacher_id ? data.teacher_id === auth.teacherId : isSchoolAdmin(auth.role));
  if (!allowed) return NextResponse.json({ error: "Conversation not found" }, { status: 404 });
  try {
    return NextResponse.json({ messages: await openThread(id, "staff") });
  } catch {
    return NextResponse.json({ error: "Couldn't load messages" }, { status: 500 });
  }
}
