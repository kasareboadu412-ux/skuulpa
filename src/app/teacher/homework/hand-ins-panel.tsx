"use client";

import { useCallback, useEffect, useState } from "react";
import { X, FileText, CheckCircle2, Clock } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";
import type { HomeworkFileLink } from "@/lib/homework-files-shared";

interface Submission {
  id: string;
  files: HomeworkFileLink[];
  note: string | null;
  submitted_at: string;
  is_late: boolean;
  score: number | null;
  teacher_comment: string | null;
  marked_at: string | null;
}

interface Row {
  student: { id: string; first_name: string; last_name: string; admission_number: string | null };
  submission: Submission | null;
}

interface Data {
  homework: { id: string; title: string; due_date: string | null; max_score: number };
  rows: Row[];
  summary: { pupils: number; submitted: number; marked: number };
}

function when(iso: string): string {
  return new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

export function HandInsPanel({ homework, onClose }: { homework: { id: string; title: string }; onClose: () => void }) {
  const [data, setData] = useState<Data | null>(null);
  const [filter, setFilter] = useState<"all" | "in" | "missing">("all");
  const [marks, setMarks] = useState<Record<string, { score: string; comment: string }>>({});
  const [saving, setSaving] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await fetch(`/api/homework/${homework.id}/submissions`);
    const json = await res.json().catch(() => ({}));
    if (!res.ok) { toast.error(json.error || "Failed to load hand-ins"); return; }
    const d = json as Data;
    setData(d);
    const m: Record<string, { score: string; comment: string }> = {};
    for (const r of d.rows) {
      if (r.submission) m[r.student.id] = { score: r.submission.score?.toString() ?? "", comment: r.submission.teacher_comment ?? "" };
    }
    setMarks(m);
  }, [homework.id]);

  // eslint-disable-next-line react-hooks/set-state-in-effect -- loading data on open
  useEffect(() => { void load(); }, [load]);

  const save = async (studentId: string) => {
    const m = marks[studentId];
    setSaving(studentId);
    try {
      const res = await fetch(`/api/homework/${homework.id}/submissions`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ student_id: studentId, score: m?.score ?? "", comment: m?.comment ?? "" }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) { toast.error(json.error || "Failed to save"); return; }
      toast.success("Mark saved");
      void load();
    } finally {
      setSaving(null);
    }
  };

  const rows = (data?.rows ?? []).filter((r) => filter === "all" || (filter === "in" ? r.submission : !r.submission));

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" role="dialog" aria-modal="true" aria-label={`Hand-ins for ${homework.title}`}>
      <Card className="w-full max-w-3xl max-h-[90vh] flex flex-col">
        <CardHeader>
          <div className="flex items-start justify-between gap-2">
            <div>
              <CardTitle>Hand-ins: {homework.title}</CardTitle>
              <CardDescription>
                {data ? `${data.summary.submitted} of ${data.summary.pupils} handed in · ${data.summary.marked} marked · out of ${data.homework.max_score}` : "Loading…"}
              </CardDescription>
            </div>
            <Button variant="ghost" size="icon" onClick={onClose} aria-label="Close"><X className="h-4 w-4" /></Button>
          </div>
          <div className="flex gap-2 pt-2">
            {(["all", "in", "missing"] as const).map((f) => (
              <Button key={f} size="sm" variant={filter === f ? "default" : "outline"} onClick={() => setFilter(f)}>
                {f === "all" ? "All pupils" : f === "in" ? "Handed in" : "Not yet"}
              </Button>
            ))}
          </div>
        </CardHeader>
        <CardContent className="overflow-y-auto space-y-2">
          {!data && <div className="h-40 bg-gray-100 rounded-lg animate-pulse" />}
          {data && rows.length === 0 && <p className="py-8 text-center text-sm text-gray-500">No pupils here.</p>}
          {rows.map(({ student, submission }) => (
            <div key={student.id} className="rounded-lg border p-3 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="font-medium text-sm">{student.first_name} {student.last_name}</p>
                  <p className="text-xs text-gray-500">{student.admission_number ?? ""}</p>
                </div>
                {submission ? (
                  <div className="flex items-center gap-2">
                    {submission.is_late && <Badge variant="warning">Late</Badge>}
                    {submission.marked_at
                      ? <Badge variant="success"><CheckCircle2 className="h-3 w-3 mr-1" />Marked</Badge>
                      : <Badge variant="info">Handed in {when(submission.submitted_at)}</Badge>}
                  </div>
                ) : (
                  <Badge variant="secondary"><Clock className="h-3 w-3 mr-1" />Not handed in</Badge>
                )}
              </div>
              {submission && (
                <>
                  <div className="flex flex-wrap gap-2">
                    {submission.files.map((f) => (
                      <a key={f.path} href={f.url ?? "#"} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 rounded-md border bg-gray-50 px-2 py-1 text-xs hover:underline">
                        <FileText className="h-3 w-3 text-gray-500" />{f.name}
                      </a>
                    ))}
                  </div>
                  {submission.note && <p className="text-xs text-gray-600">Note from parent: “{submission.note}”</p>}
                  <div className="flex flex-wrap items-center gap-2">
                    <Input
                      className="w-24 h-8"
                      type="number"
                      min={0}
                      max={data?.homework.max_score}
                      placeholder="Score"
                      aria-label={`Score for ${student.first_name}`}
                      value={marks[student.id]?.score ?? ""}
                      onChange={(e) => setMarks((m) => ({ ...m, [student.id]: { ...(m[student.id] ?? { comment: "" }), score: e.target.value } }))}
                    />
                    <span className="text-xs text-gray-500">/ {data?.homework.max_score}</span>
                    <Input
                      className="flex-1 min-w-[180px] h-8"
                      placeholder="Comment for the parent (optional)"
                      aria-label={`Comment for ${student.first_name}`}
                      value={marks[student.id]?.comment ?? ""}
                      onChange={(e) => setMarks((m) => ({ ...m, [student.id]: { ...(m[student.id] ?? { score: "" }), comment: e.target.value } }))}
                    />
                    <Button size="sm" onClick={() => save(student.id)} disabled={saving === student.id}>
                      {saving === student.id ? "Saving…" : submission.marked_at ? "Update" : "Save mark"}
                    </Button>
                  </div>
                </>
              )}
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}
