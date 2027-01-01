import { NextRequest, NextResponse } from "next/server";
import { requireParent, verifyParentOwnsStudent } from "@/lib/auth-guard";
import { openThread } from "@/lib/messages";
import { getServiceClient } from "@/lib/supabase-server";

export const runtime = "nodejs";

/** GET /api/parent/messages/[id]: one conversation. Opening it marks it read. */
export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireParent();
  if (auth instanceof NextResponse) return auth;
  const { id } = await params;
  const { data } = await getServiceClient().from("message_threads").select("student_id").eq("id", id).eq("parent_user_id", auth.userId).maybeSingle();
  if (!data || !(await verifyParentOwnsStudent(data.student_id, auth.userId, auth.parentPhone))) {
    return NextResponse.json({ error: "Conversation not found" }, { status: 404 });
  }
  try {
    return NextResponse.json({ messages: await openThread(id, "parent") });
  } catch {
    return NextResponse.json({ error: "Couldn't load messages" }, { status: 500 });
  }
}
