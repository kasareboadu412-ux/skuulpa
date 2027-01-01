import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase-server";
import { isSchoolClosed, parentChildrenFilter, requireParent } from "@/lib/auth-guard";

export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  const auth = await requireParent();
  if (auth instanceof NextResponse) return auth;
  const { userId, parentPhone } = auth;

  try {
    const body = await request.json();
    const { homeworkId } = body;

    if (!homeworkId) return NextResponse.json({ error: "homeworkId is required" }, { status: 400 });

    const supabase = getServiceClient();

    // Only homework set for a class one of this parent's children is in.
    const { data: hw } = await supabase
      .from("homework")
      .select("id, class_id")
      .eq("id", homeworkId)
      .maybeSingle();
    if (!hw) return NextResponse.json({ error: "Homework not found" }, { status: 404 });

    const { data: ownChild } = await supabase
      .from("students")
      .select("id, school:schools(status)")
      .eq("class_id", (hw as { class_id: string }).class_id)
      .eq("status", "active")
      .or(parentChildrenFilter(userId, parentPhone))
      .limit(1)
      .maybeSingle();
    const owns = !!ownChild && !isSchoolClosed((ownChild as unknown as { school: { status: string | null } | null }).school);
    if (!owns) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

    // unique(homework_id, parent_phone): viewing again is a no-op, not an error.
    const { error: viewError } = await supabase
      .from("homework_views")
      .upsert(
        { homework_id: homeworkId, parent_phone: parentPhone, viewed_at: new Date().toISOString() } as never,
        { onConflict: "homework_id,parent_phone", ignoreDuplicates: true }
      );

    if (viewError) return NextResponse.json({ error: viewError.message }, { status: 500 });
    return NextResponse.json({ success: true });
  } catch (error: unknown) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Internal server error" }, { status: 500 });
  }
}
