"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { BookOpen, Plus, X, Calendar, Paperclip, FileText, Trash2, Inbox } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription, CardFooter } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { formatDate } from "@/lib/utils";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { toast } from "sonner";
import { FILE_ACCEPT, MAX_FILES, formatBytes, type HomeworkFile, type HomeworkFileLink } from "@/lib/homework-files-shared";
import { uploadHomeworkFiles } from "@/lib/homework-upload";
import { HandInsPanel } from "./hand-ins-panel";

interface ClassOption { id: string; name: string }
interface SubjectOption { id: string; name: string }

interface Homework {
  id: string;
  title: string;
  description: string | null;
  due_date: string | null;
  created_at: string;
  class?: ClassOption | null;
  subject?: SubjectOption | null;
  max_score?: number | null;
  attachments?: HomeworkFileLink[];
  homework_views?: Array<{ count: number }>;
  homework_submissions?: Array<{ count: number }>;
}

/** Save a homework's full file list (files left out are deleted). */
async function saveAttachments(homeworkId: string, files: HomeworkFile[]): Promise<string | null> {
  const res = await fetch(`/api/homework/${homeworkId}/attachments`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ attachments: files.map((f) => ({ path: f.path, name: f.name })) }),
  });
  const json = await res.json().catch(() => ({}));
  return res.ok ? null : json.error || "Failed to save the files";
}

interface TeacherMe {
  teacher: { id: string };
  owned_classes: Array<ClassOption>;
  subject_assignments: Array<{ class?: ClassOption | null; subject?: SubjectOption | null }>;
  class_subjects?: Record<string, SubjectOption[]>;
}

export default function TeacherHomeworkPage() {
  const [homework, setHomework] = useState<Homework[]>([]);
  const [classes, setClasses] = useState<ClassOption[]>([]);
  const [subjects, setSubjects] = useState<SubjectOption[]>([]);
  const [classSubjects, setClassSubjects] = useState<Record<string, SubjectOption[]>>({});
  const [teacherId, setTeacherId] = useState<string>("");
  const [loading, setLoading] = useState(true);
  const [showDialog, setShowDialog] = useState(false);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({
    title: "",
    description: "",
    class_id: "",
    subject_id: "",
    due_date: "",
    max_score: "10",
  });
  const [picked, setPicked] = useState<File[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [handIns, setHandIns] = useState<Homework | null>(null);
  const attachInput = useRef<HTMLInputElement>(null);
  const attachTarget = useRef<Homework | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const meRes = await fetch("/api/teachers/me");
      const meJson = await meRes.json();
      if (!meRes.ok) { toast.error(meJson.error || "Failed"); return; }
      const me: TeacherMe = meJson.data;
      setTeacherId(me.teacher.id);

      const classMap = new Map<string, ClassOption>();
      const subjectMap = new Map<string, SubjectOption>();
      me.owned_classes.forEach((c) => classMap.set(c.id, c));
      me.subject_assignments.forEach((a) => {
        if (a.class) classMap.set(a.class.id, a.class);
        if (a.subject) subjectMap.set(a.subject.id, a.subject);
      });
      setClasses(Array.from(classMap.values()));
      setSubjects(Array.from(subjectMap.values()));
      setClassSubjects(me.class_subjects ?? {});

      const hRes = await fetch(`/api/homework?teacher_id=${me.teacher.id}`);
      const hJson = await hRes.json();
      if (hRes.ok) setHomework(hJson.data ?? []);
    } catch {
      toast.error("Network error");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const handleCreate = async () => {
    if (!form.title.trim() || !form.class_id) {
      toast.error("Title and class are required");
      return;
    }
    setSaving(true);
    try {
      const res = await fetch("/api/homework", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: form.title.trim(),
          description: form.description.trim() || null,
          class_id: form.class_id,
          subject_id: form.subject_id || null,
          teacher_id: teacherId,
          due_date: form.due_date || null,
          max_score: form.max_score || null,
        }),
      });
      const data = await res.json();
      if (!res.ok) { toast.error(data.error || "Failed to create homework"); return; }

      if (picked.length > 0) {
        const hwId = data.data.id as string;
        const up = await uploadHomeworkFiles(`/api/homework/${hwId}/attachments`, {}, picked);
        const problem = "error" in up ? up.error : await saveAttachments(hwId, up.files);
        if (problem) toast.error(`Homework assigned, but the files were not attached: ${problem}`);
        else toast.success("Homework assigned with files");
      } else {
        toast.success("Homework assigned");
      }
      setShowDialog(false);
      setForm({ title: "", description: "", class_id: "", subject_id: "", due_date: "", max_score: "10" });
      setPicked([]);
      void load();
    } catch {
      toast.error("Network error");
    } finally {
      setSaving(false);
    }
  };

  const addFiles = async (hw: Homework, files: File[]) => {
    if (files.length === 0) return;
    const current = hw.attachments ?? [];
    if (current.length + files.length > MAX_FILES) { toast.error(`At most ${MAX_FILES} files per homework`); return; }
    setBusyId(hw.id);
    try {
      const up = await uploadHomeworkFiles(`/api/homework/${hw.id}/attachments`, {}, files);
      if ("error" in up) { toast.error(up.error); return; }
      const problem = await saveAttachments(hw.id, [...current, ...up.files]);
      if (problem) { toast.error(problem); return; }
      toast.success(files.length === 1 ? "File attached" : `${files.length} files attached`);
      void load();
    } finally {
      setBusyId(null);
    }
  };

  const removeFile = async (hw: Homework, path: string) => {
    if (!window.confirm("Remove this file? Parents will no longer be able to download it.")) return;
    setBusyId(hw.id);
    try {
      const problem = await saveAttachments(hw.id, (hw.attachments ?? []).filter((f) => f.path !== path));
      if (problem) { toast.error(problem); return; }
      toast.success("File removed");
      void load();
    } finally {
      setBusyId(null);
    }
  };

  const deleteHomework = async (hw: Homework) => {
    if (!window.confirm(`Delete "${hw.title}"? Its files and every pupil's hand-in will be deleted too.`)) return;
    setBusyId(hw.id);
    try {
      const res = await fetch(`/api/homework/${hw.id}`, { method: "DELETE" });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) { toast.error(json.error || "Failed to delete"); return; }
      toast.success("Homework deleted");
      void load();
    } finally {
      setBusyId(null);
    }
  };

  if (loading) {
    return <div className="p-6 space-y-4"><div className="h-8 bg-gray-200 rounded w-48 animate-pulse" /><div className="h-64 bg-gray-100 rounded-xl animate-pulse" /></div>;
  }

  const subjectOptions = form.class_id ? (classSubjects[form.class_id] ?? []) : subjects;

  return (
    <div className="p-6 space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Homework</h1>
          <p className="text-sm text-gray-500 mt-1">Assign and track homework</p>
        </div>
        <Button onClick={() => setShowDialog(true)} disabled={classes.length === 0}>
          <Plus className="h-4 w-4 mr-2" />Assign Homework
        </Button>
      </div>

      {homework.length === 0 ? (
        <Card><CardContent className="py-12 text-center"><BookOpen className="h-12 w-12 text-gray-300 mx-auto mb-3" /><p className="text-gray-500">No homework assigned yet.</p></CardContent></Card>
      ) : (
        <div className="space-y-3">
          {homework.map((h) => (
            <Card key={h.id}>
              <CardHeader>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <CardTitle className="text-base">{h.title}</CardTitle>
                    <CardDescription className="text-xs">
                      {h.class?.name ?? "—"}{h.subject ? ` · ${h.subject.name}` : ""}
                    </CardDescription>
                  </div>
                  {h.due_date && <Badge variant="warning"><Calendar className="h-3 w-3 mr-1" />{formatDate(h.due_date)}</Badge>}
                </div>
              </CardHeader>
              <CardContent className="space-y-3">
                {h.description && <p className="text-sm text-gray-600">{h.description}</p>}
                {(h.attachments ?? []).length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {(h.attachments ?? []).map((f) => (
                      <span key={f.path} className="inline-flex items-center gap-1 rounded-md border bg-gray-50 pl-2 pr-1 py-1 text-xs">
                        <FileText className="h-3 w-3 text-gray-500" />
                        <a href={f.url ?? "#"} target="_blank" rel="noreferrer" className="hover:underline max-w-[180px] truncate">{f.name}</a>
                        <span className="text-gray-400">{formatBytes(f.size)}</span>
                        <button type="button" aria-label={`Remove ${f.name}`} className="rounded p-0.5 text-gray-400 hover:bg-red-50 hover:text-red-600" disabled={busyId === h.id} onClick={() => removeFile(h, f.path)}>
                          <X className="h-3 w-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </CardContent>
              <CardFooter className="flex flex-wrap items-center justify-between gap-2 text-xs text-gray-500">
                <span>Seen by {h.homework_views?.[0]?.count ?? 0} parents · Assigned {formatDate(h.created_at)}</span>
                <div className="flex flex-wrap gap-2">
                  <Button variant="outline" size="sm" onClick={() => setHandIns(h)}>
                    <Inbox className="h-3.5 w-3.5 mr-1" />Hand-ins ({h.homework_submissions?.[0]?.count ?? 0})
                  </Button>
                  <Button variant="outline" size="sm" disabled={busyId === h.id} onClick={() => { attachTarget.current = h; attachInput.current?.click(); }}>
                    <Paperclip className="h-3.5 w-3.5 mr-1" />{busyId === h.id ? "Working…" : "Attach files"}
                  </Button>
                  <Button variant="ghost" size="sm" className="text-red-600 hover:text-red-700" disabled={busyId === h.id} onClick={() => deleteHomework(h)} aria-label={`Delete ${h.title}`}>
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </CardFooter>
            </Card>
          ))}
        </div>
      )}

      <input
        ref={attachInput}
        type="file"
        multiple
        accept={FILE_ACCEPT}
        className="hidden"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = "";
          if (attachTarget.current) void addFiles(attachTarget.current, files);
        }}
      />

      {handIns && <HandInsPanel homework={handIns} onClose={() => { setHandIns(null); void load(); }} />}

      {showDialog && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <Card className="w-full max-w-md max-h-[90vh] overflow-y-auto">
            <CardHeader>
              <div className="flex items-center justify-between">
                <CardTitle>Assign Homework</CardTitle>
                <Button aria-label="Close" variant="ghost" size="icon" onClick={() => setShowDialog(false)}><X className="h-4 w-4" /></Button>
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="space-y-2">
                <Label>Title</Label>
                <Input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="e.g. Algebra Chapter 5 exercises" />
              </div>
              <div className="space-y-2">
                <Label>Description</Label>
                <Input value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
              </div>
              <div className="space-y-2">
                <Label>Class</Label>
                <Select value={form.class_id} onValueChange={(v) => setForm({ ...form, class_id: v })}>
                  <SelectTrigger><SelectValue placeholder="Select class" /></SelectTrigger>
                  <SelectContent>
                    {classes.map((c) => (<SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>))}
                  </SelectContent>
                </Select>
              </div>
              {subjectOptions.length > 0 && (
                <div className="space-y-2">
                  <Label>Subject (optional)</Label>
                  <Select value={form.subject_id || "none"} onValueChange={(v) => setForm({ ...form, subject_id: v === "none" ? "" : v })}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">No subject</SelectItem>
                      {subjectOptions.map((s) => (<SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>))}
                    </SelectContent>
                  </Select>
                </div>
              )}
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-2">
                  <Label>Due Date</Label>
                  <Input type="date" value={form.due_date} onChange={(e) => setForm({ ...form, due_date: e.target.value })} />
                </div>
                <div className="space-y-2">
                  <Label>Marked out of</Label>
                  <Input type="number" min={1} value={form.max_score} onChange={(e) => setForm({ ...form, max_score: e.target.value })} />
                </div>
              </div>
              <div className="space-y-2">
                <Label>Files for pupils (optional)</Label>
                <Input
                  type="file"
                  multiple
                  accept={FILE_ACCEPT}
                  onChange={(e) => {
                    const files = Array.from(e.target.files ?? []);
                    e.target.value = "";
                    setPicked((p) => [...p, ...files].slice(0, MAX_FILES));
                  }}
                />
                <p className="text-xs text-gray-500">Worksheets as photos, PDF, Word or PowerPoint. Up to {MAX_FILES} files, 10 MB each.</p>
                {picked.length > 0 && (
                  <ul className="space-y-1">
                    {picked.map((f, i) => (
                      <li key={`${f.name}-${i}`} className="flex items-center justify-between rounded border px-2 py-1 text-xs">
                        <span className="truncate">{f.name} <span className="text-gray-400">{formatBytes(f.size)}</span></span>
                        <button type="button" aria-label={`Remove ${f.name}`} onClick={() => setPicked((p) => p.filter((_, j) => j !== i))}><X className="h-3 w-3" /></button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </CardContent>
            <CardFooter className="flex justify-end gap-2">
              <Button variant="outline" onClick={() => { setShowDialog(false); setPicked([]); }} disabled={saving}>Cancel</Button>
              <Button onClick={handleCreate} disabled={saving}>{saving ? "Saving..." : "Assign"}</Button>
            </CardFooter>
          </Card>
        </div>
      )}
    </div>
  );
}
