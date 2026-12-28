import { getServiceClient } from "./supabase-server";
import {
  HOMEWORK_BUCKET,
  MAX_FILES,
  fileProblem,
  type FileMeta,
  type HomeworkFile,
  type HomeworkFileLink,
} from "./homework-files-shared";

type Db = ReturnType<typeof getServiceClient>;

const LINK_SECONDS = 60 * 60; // download links last an hour

/** Folder of a homework's own files (the teacher's worksheets). */
export function attachmentFolder(schoolId: string, homeworkId: string): string {
  return `${schoolId}/homework/${homeworkId}/files`;
}

/** Folder of one child's hand-in for a homework. */
export function submissionFolder(schoolId: string, homeworkId: string, studentId: string): string {
  return `${schoolId}/homework/${homeworkId}/submissions/${studentId}`;
}

function safeName(name: string): string {
  const cleaned = name.normalize("NFKD").replace(/[^\w.\- ]+/g, "").replace(/\s+/g, "_").slice(-80);
  return cleaned || "file";
}

export function parseFileMetas(raw: unknown): { files: FileMeta[] } | { error: string } {
  if (!Array.isArray(raw) || raw.length === 0) return { error: "Choose at least one file" };
  if (raw.length > MAX_FILES) return { error: `At most ${MAX_FILES} files at a time` };
  const files: FileMeta[] = [];
  for (const r of raw as Array<Record<string, unknown>>) {
    const f = { name: String(r?.name ?? ""), size: Number(r?.size ?? 0), type: String(r?.type ?? "") };
    const problem = fileProblem(f);
    if (problem) return { error: problem };
    files.push(f);
  }
  return { files };
}

/** Signed upload slots in `folder`, one per file; the browser uploads straight to storage. */
export async function signUploads(
  db: Db,
  folder: string,
  files: FileMeta[]
): Promise<{ uploads: Array<FileMeta & { path: string; token: string }> } | { error: string }> {
  const uploads: Array<FileMeta & { path: string; token: string }> = [];
  for (const f of files) {
    const path = `${folder}/${crypto.randomUUID().slice(0, 8)}-${safeName(f.name)}`;
    const { data, error } = await db.storage.from(HOMEWORK_BUCKET).createSignedUploadUrl(path);
    if (error || !data) return { error: "Could not prepare the upload. Please try again." };
    uploads.push({ ...f, path, token: data.token });
  }
  return { uploads };
}

/**
 * Check the files the browser says it uploaded: each must sit in `folder` and
 * exist in storage. Returns the files with the stored size and type.
 */
export async function verifyUploaded(db: Db, folder: string, raw: unknown): Promise<{ files: HomeworkFile[] } | { error: string }> {
  if (!Array.isArray(raw)) return { error: "files must be a list" };
  if (raw.length > MAX_FILES) return { error: `At most ${MAX_FILES} files` };
  const { data: stored, error } = await db.storage.from(HOMEWORK_BUCKET).list(folder, { limit: 1000 });
  if (error) return { error: "Could not check the uploaded files" };
  const byName = new Map((stored ?? []).map((o) => [o.name, o]));
  const files: HomeworkFile[] = [];
  for (const r of raw as Array<Record<string, unknown>>) {
    const path = String(r?.path ?? "");
    const objName = path.slice(folder.length + 1);
    if (!path.startsWith(folder + "/") || objName.includes("/")) return { error: "A file is not in the right place" };
    const obj = byName.get(objName);
    if (!obj) return { error: `${String(r?.name ?? "A file")} did not finish uploading. Please try again.` };
    const meta = (obj.metadata ?? {}) as { size?: number; mimetype?: string };
    files.push({
      path,
      name: String(r?.name ?? objName).slice(0, 120),
      size: Number(meta.size ?? r?.size ?? 0),
      type: String(meta.mimetype ?? r?.type ?? ""),
    });
  }
  return { files };
}

/**
 * Delete everything in `folder` except the files in `keep`: the files that
 * were replaced, and any upload that was started but never saved.
 */
export async function pruneFolder(db: Db, folder: string, keep: HomeworkFile[] = []): Promise<void> {
  const keepPaths = new Set(keep.map((f) => f.path));
  const { data: stored } = await db.storage.from(HOMEWORK_BUCKET).list(folder, { limit: 1000 });
  const gone = (stored ?? [])
    .filter((o) => o.id) // files only, not sub-folders
    .map((o) => `${folder}/${o.name}`)
    .filter((p) => !keepPaths.has(p));
  if (gone.length) await db.storage.from(HOMEWORK_BUCKET).remove(gone);
}

/** Delete every file of a homework: the teacher's files and all hand-ins. */
export async function removeHomeworkFiles(db: Db, schoolId: string, homeworkId: string): Promise<void> {
  await pruneFolder(db, attachmentFolder(schoolId, homeworkId));
  const subRoot = `${schoolId}/homework/${homeworkId}/submissions`;
  const { data: children } = await db.storage.from(HOMEWORK_BUCKET).list(subRoot, { limit: 1000 });
  for (const c of children ?? []) {
    if (!c.id) await pruneFolder(db, `${subRoot}/${c.name}`);
  }
}

/** Stored file lists as saved in the database (ignores anything malformed). */
export function asFiles(raw: unknown): HomeworkFile[] {
  if (!Array.isArray(raw)) return [];
  return (raw as Array<Record<string, unknown>>)
    .filter((f) => f && typeof f === "object" && typeof f.path === "string")
    .map((f) => ({ path: String(f.path), name: String(f.name ?? "file"), size: Number(f.size ?? 0), type: String(f.type ?? "") }));
}

/** Add an hour-long download link to each file. */
export async function withLinks(db: Db, files: HomeworkFile[]): Promise<HomeworkFileLink[]> {
  if (files.length === 0) return [];
  const { data } = await db.storage.from(HOMEWORK_BUCKET).createSignedUrls(files.map((f) => f.path), LINK_SECONDS, { download: false });
  const urls = new Map((data ?? []).map((d) => [d.path, d.signedUrl]));
  return files.map((f) => ({ ...f, url: urls.get(f.path) ?? null }));
}

/** Download links for many file lists in one request. */
export async function withLinksMany(db: Db, lists: HomeworkFile[][]): Promise<HomeworkFileLink[][]> {
  const all = lists.flat();
  if (all.length === 0) return lists.map(() => []);
  const linked = await withLinks(db, all);
  const byPath = new Map(linked.map((f) => [f.path, f]));
  return lists.map((l) => l.map((f) => byPath.get(f.path) ?? { ...f, url: null }));
}
