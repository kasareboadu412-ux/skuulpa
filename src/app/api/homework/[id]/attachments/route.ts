import { NextRequest, NextResponse } from "next/server";
import { requireStaff } from "@/lib/auth-guard";
import { getServiceClient } from "@/lib/supabase-server";
import { homeworkForStaff } from "@/lib/homework-access";
import { attachmentFolder, parseFileMetas, pruneFolder, signUploads, verifyUploaded, withLinks } from "@/lib/homework-files";

export const runtime = "nodejs";

/**
 * POST /api/homework/:id/attachments  { files: [{ name, size, type }] }
 * Upload slots for new worksheet files; the browser uploads to them directly.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireStaff();
  if (auth instanceof NextResponse) return auth;
  const { id } = await params;
  const found = await homeworkForStaff(auth, id);
  if ("error" in found) return NextResponse.json({ error: found.error }, { status: found.status });

  const body = await request.json().catch(() => ({}));
  const parsed = parseFileMetas(body.files);
  if ("error" in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 });

  const signed = await signUploads(getServiceClient(), attachmentFolder(auth.schoolId, id), parsed.files);
  if ("error" in signed) return NextResponse.json({ error: signed.error }, { status: 500 });
  return NextResponse.json({ uploads: signed.uploads });
}

/**
 * PUT /api/homework/:id/attachments  { attachments: [{ path, name }] }
 * Sets the homework's files. Files left out are deleted from storage.
 */
export async function PUT(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireStaff();
  if (auth instanceof NextResponse) return auth;
  const { id } = await params;
  const found = await homeworkForStaff(auth, id);
  if ("error" in found) return NextResponse.json({ error: found.error }, { status: found.status });

  const body = await request.json().catch(() => ({}));
  const db = getServiceClient();
  const folder = attachmentFolder(auth.schoolId, id);
  const checked = await verifyUploaded(db, folder, body.attachments);
  if ("error" in checked) return NextResponse.json({ error: checked.error }, { status: 400 });

  const { error } = await db.from("homework").update({ attachments: checked.files } as never).eq("id", id);
  if (error) return NextResponse.json({ error: "Failed to save the files" }, { status: 400 });
  await pruneFolder(db, folder, checked.files);

  return NextResponse.json({ attachments: await withLinks(db, checked.files) });
}
