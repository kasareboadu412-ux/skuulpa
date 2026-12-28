"use client";

import { supabase } from "./supabase";
import { HOMEWORK_BUCKET, MAX_FILES, fileProblem, type HomeworkFile } from "./homework-files-shared";

const SHRINKABLE = ["image/jpeg", "image/png", "image/webp"];
const MAX_SIDE = 1600;

/** Shrink a phone photo to at most 1600px on its longest side (JPEG). Other files are left as they are. */
export async function shrinkImage(file: File): Promise<File> {
  if (!SHRINKABLE.includes(file.type) || file.size < 400 * 1024) return file;
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bmp.width * scale);
    canvas.height = Math.round(bmp.height * scale);
    canvas.getContext("2d")?.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, "image/jpeg", 0.82));
    if (!blob || blob.size >= file.size) return file;
    const name = file.name.replace(/\.(png|webp|jpe?g)$/i, "") + ".jpg";
    return new File([blob], name, { type: "image/jpeg" });
  } catch {
    return file;
  }
}

/**
 * Upload files: ask `signUrl` for upload slots (sending `extra` plus the file
 * list), then upload each file straight to storage. Returns the stored files,
 * ready to be saved with the homework or hand-in.
 */
export async function uploadHomeworkFiles(
  signUrl: string,
  extra: Record<string, unknown>,
  picked: File[]
): Promise<{ files: HomeworkFile[] } | { error: string }> {
  if (picked.length === 0) return { files: [] };
  if (picked.length > MAX_FILES) return { error: `At most ${MAX_FILES} files at a time` };
  const files = await Promise.all(picked.map(shrinkImage));
  for (const f of files) {
    const problem = fileProblem({ name: f.name, size: f.size, type: f.type });
    if (problem) return { error: problem };
  }

  const res = await fetch(signUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...extra, files: files.map((f) => ({ name: f.name, size: f.size, type: f.type })) }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) return { error: json.error || "Could not start the upload" };

  const uploads = json.uploads as Array<{ path: string; token: string; name: string; size: number; type: string }>;
  const out: HomeworkFile[] = [];
  for (let i = 0; i < uploads.length; i++) {
    const u = uploads[i];
    const { error } = await supabase.storage.from(HOMEWORK_BUCKET).uploadToSignedUrl(u.path, u.token, files[i], { contentType: files[i].type });
    if (error) return { error: `${files[i].name} could not be uploaded. Check your connection and try again.` };
    out.push({ path: u.path, name: u.name, size: u.size, type: u.type });
  }
  return { files: out };
}
