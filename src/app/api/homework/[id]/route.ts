import { NextRequest, NextResponse } from "next/server";
import { requireStaff } from "@/lib/auth-guard";
import { getServiceClient } from "@/lib/supabase-server";
import { homeworkForStaff } from "@/lib/homework-access";
import { removeHomeworkFiles } from "@/lib/homework-files";

export const runtime = "nodejs";

/** DELETE /api/homework/:id: the homework, its files and every hand-in. */
export async function DELETE(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireStaff();
  if (auth instanceof NextResponse) return auth;
  const { id } = await params;

  const found = await homeworkForStaff(auth, id);
  if ("error" in found) return NextResponse.json({ error: found.error }, { status: found.status });

  const db = getServiceClient();
  await removeHomeworkFiles(db, auth.schoolId, id);
  const { error } = await db.from("homework").delete().eq("id", id);
  if (error) return NextResponse.json({ error: "Failed to delete homework" }, { status: 400 });
  return NextResponse.json({ success: true });
}
