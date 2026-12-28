"use client";

import { useRef, useState } from "react";
import { Camera, CheckCircle2, FileText, Upload, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";
import { FILE_ACCEPT, MAX_FILES, formatBytes, type HomeworkFileLink } from "@/lib/homework-files-shared";
import { uploadHomeworkFiles } from "@/lib/homework-upload";

export interface Submission {
  files: HomeworkFileLink[];
  note: string | null;
  submitted_at: string;
  is_late: boolean;
  score: number | null;
  teacher_comment: string | null;
  marked_at: string | null;
}

function when(iso: string): string {
  return new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

/** The child's hand-in for one homework: hand in, hand in again, or see the mark. */
export function HandIn({
  homeworkId,
  studentId,
  maxScore,
  submission,
  onSaved,
}: {
  homeworkId: string;
  studentId: string;
  maxScore: number;
  submission: Submission | null;
  onSaved: (s: Submission) => void;
}) {
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<File[]>([]);
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const cameraInput = useRef<HTMLInputElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const add = (files: FileList | null) => {
    const list = Array.from(files ?? []);
    setPicked((p) => {
      const next = [...p, ...list];
      if (next.length > MAX_FILES) toast.error(`At most ${MAX_FILES} files`);
      return next.slice(0, MAX_FILES);
    });
  };

  const submit = async () => {
    if (picked.length === 0) { toast.error("Add a photo or file of the work"); return; }
    setSaving(true);
    try {
      const up = await uploadHomeworkFiles("/api/parent/homework/submission", { homeworkId, studentId }, picked);
      if ("error" in up) { toast.error(up.error); return; }
      const res = await fetch("/api/parent/homework/submission", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ homeworkId, studentId, note, files: up.files.map((f) => ({ path: f.path, name: f.name })) }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) { toast.error(json.error || "Failed to hand in"); return; }
      toast.success(submission ? "Work handed in again" : "Work handed in");
      onSaved(json.submission as Submission);
      setOpen(false);
      setPicked([]);
      setNote("");
    } finally {
      setSaving(false);
    }
  };

  const marked = !!submission?.marked_at;

  return (
    <div className="rounded-lg border bg-gray-50/60 p-3 space-y-2">
      {submission ? (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <CheckCircle2 className="h-4 w-4 text-green-600" />
            <span className="font-medium">Handed in {when(submission.submitted_at)}</span>
            {submission.is_late && <Badge variant="warning" className="text-[10px]">Late</Badge>}
          </div>
          <div className="flex flex-wrap gap-2">
            {submission.files.map((f) => (
              <a key={f.path} href={f.url ?? "#"} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 rounded-md border bg-white px-2 py-1 text-xs">
                <FileText className="h-3 w-3" />{f.name}
              </a>
            ))}
          </div>
          {marked && (
            <div className="rounded-md bg-white border p-2 text-sm">
              {submission.score !== null && <p className="font-semibold">Score: {Number(submission.score)} / {maxScore}</p>}
              {submission.teacher_comment && <p className="text-gray-700">Teacher: “{submission.teacher_comment}”</p>}
            </div>
          )}
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">Not handed in yet.</p>
      )}

      {!marked && !open && (
        <Button size="sm" variant={submission ? "outline" : "default"} className="h-8 text-xs gap-1" onClick={() => setOpen(true)}>
          <Upload className="h-3 w-3" />{submission ? "Replace hand-in" : "Hand in work"}
        </Button>
      )}

      {open && (
        <div className="space-y-2">
          {submission && <p className="text-xs text-amber-700">Handing in again replaces and deletes the files handed in before.</p>}
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" className="h-8 text-xs gap-1" onClick={() => cameraInput.current?.click()}>
              <Camera className="h-3 w-3" />Take photo
            </Button>
            <Button size="sm" variant="outline" className="h-8 text-xs gap-1" onClick={() => fileInput.current?.click()}>
              <FileText className="h-3 w-3" />Choose file
            </Button>
          </div>
          <input ref={cameraInput} type="file" accept="image/*" capture="environment" className="hidden" onChange={(e) => { add(e.target.files); e.target.value = ""; }} />
          <input ref={fileInput} type="file" multiple accept={FILE_ACCEPT} className="hidden" onChange={(e) => { add(e.target.files); e.target.value = ""; }} />
          {picked.length > 0 && (
            <ul className="space-y-1">
              {picked.map((f, i) => (
                <li key={`${f.name}-${i}`} className="flex items-center justify-between rounded border bg-white px-2 py-1 text-xs">
                  <span className="truncate">{f.name} <span className="text-gray-400">{formatBytes(f.size)}</span></span>
                  <button type="button" aria-label={`Remove ${f.name}`} onClick={() => setPicked((p) => p.filter((_, j) => j !== i))}><X className="h-3 w-3" /></button>
                </li>
              ))}
            </ul>
          )}
          <textarea
            className="w-full rounded-md border bg-white p-2 text-xs"
            rows={2}
            maxLength={500}
            placeholder="Note for the teacher (optional)"
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
          <div className="flex gap-2">
            <Button size="sm" className="h-8 text-xs" onClick={submit} disabled={saving || picked.length === 0}>
              {saving ? "Uploading…" : "Hand in"}
            </Button>
            <Button size="sm" variant="ghost" className="h-8 text-xs" onClick={() => { setOpen(false); setPicked([]); }} disabled={saving}>
              Cancel
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
