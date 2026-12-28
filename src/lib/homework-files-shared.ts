/** Homework file rules, shared by the browser and the server. */

export const HOMEWORK_BUCKET = "homework";
export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_FILES = 5;

export const ALLOWED_TYPES = [
  "application/pdf",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-powerpoint",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/heic",
  "image/heif",
  "text/plain",
];

/** For <input type="file" accept=…>. */
export const FILE_ACCEPT = "image/*,.pdf,.doc,.docx,.ppt,.pptx,.txt";

/** A stored file as kept on homework.attachments / homework_submissions.files. */
export interface HomeworkFile {
  path: string;
  name: string;
  size: number;
  type: string;
}

/** The same, with a short-lived download link added for the reader. */
export interface HomeworkFileLink extends HomeworkFile {
  url: string | null;
}

export interface FileMeta {
  name: string;
  size: number;
  type: string;
}

/** Why a file can't be uploaded, or null if it can. */
export function fileProblem(f: FileMeta): string | null {
  if (!ALLOWED_TYPES.includes(f.type)) return `${f.name}: only photos, PDF, Word, PowerPoint or text files can be uploaded`;
  if (f.size <= 0) return `${f.name} is empty`;
  if (f.size > MAX_FILE_BYTES) return `${f.name} is larger than 10 MB`;
  return null;
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}
