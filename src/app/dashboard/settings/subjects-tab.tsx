"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { toast } from "sonner";
import { Plus, Trash2, ListPlus } from "lucide-react";

interface Subject { id: string; name: string; code: string | null }
interface ClassOption { id: string; name: string }
interface TeacherOption { id: string; first_name: string; last_name: string }
interface Assignment { id: string; class_id: string; subject_id: string; teacher_id: string }

async function getJson(url: string) {
  const res = await fetch(url);
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "Request failed");
  return data;
}

export function SubjectsTab() {
  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [classes, setClasses] = useState<ClassOption[]>([]);
  const [teachers, setTeachers] = useState<TeacherOption[]>([]);
  const [assignments, setAssignments] = useState<Assignment[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [newName, setNewName] = useState("");
  const [classId, setClassId] = useState("");
  const [reloadKey, setReloadKey] = useState(0);
  const reload = useCallback(() => setReloadKey((k) => k + 1), []);

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      getJson("/api/subjects"),
      getJson("/api/classes"),
      getJson("/api/teachers?status=active"),
      getJson("/api/subjects/assignments"),
    ])
      .then(([s, c, t, a]) => {
        if (cancelled) return;
        setSubjects(s.data ?? []);
        const cls = (c.data ?? []) as ClassOption[];
        setClasses(cls);
        setClassId((prev) => prev || cls[0]?.id || "");
        setTeachers(t.data ?? []);
        setAssignments(a.data ?? []);
      })
      .catch((e: Error) => { if (!cancelled) toast.error(e.message); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [reloadKey]);

  const teacherFor = useMemo(() => {
    const m = new Map<string, string>();
    for (const a of assignments) if (a.class_id === classId) m.set(a.subject_id, a.teacher_id);
    return m;
  }, [assignments, classId]);

  const send = async (url: string, method: string, body?: unknown) => {
    setBusy(true);
    try {
      const res = await fetch(url, {
        method,
        headers: body ? { "Content-Type": "application/json" } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error || "Something went wrong");
        return null;
      }
      return data;
    } catch {
      toast.error("Network error");
      return null;
    } finally {
      setBusy(false);
    }
  };

  const addSubject = async () => {
    if (!newName.trim()) return;
    const data = await send("/api/subjects", "POST", { name: newName.trim() });
    if (!data) return;
    toast.success(`${newName.trim()} added`);
    setNewName("");
    reload();
  };

  const addStandard = async () => {
    const data = await send("/api/subjects", "POST", { standard: true });
    if (!data) return;
    toast.success(data.count ? `${data.count} subjects added` : "You already have all the standard subjects");
    reload();
  };

  const removeSubject = async (s: Subject) => {
    if (!confirm(`Delete ${s.name}?`)) return;
    const data = await send(`/api/subjects/${s.id}`, "DELETE");
    if (!data) return;
    toast.success(`${s.name} deleted`);
    reload();
  };

  const assign = async (subjectId: string, teacherId: string) => {
    const data = await send("/api/subjects/assignments", "PUT", {
      class_id: classId,
      subject_id: subjectId,
      teacher_id: teacherId === "none" ? null : teacherId,
    });
    if (!data) return;
    toast.success("Saved");
    reload();
  };

  if (loading) return <p className="text-sm text-gray-500 py-6 text-center">Loading subjects...</p>;

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="flex flex-row items-start justify-between gap-4">
          <div>
            <CardTitle>Subjects</CardTitle>
            <CardDescription>
              Used for homework, assessments, schemes of work and report cards.
            </CardDescription>
          </div>
          <Button variant="outline" onClick={addStandard} disabled={busy}>
            <ListPlus className="w-4 h-4 mr-2" />Add standard GES subjects
          </Button>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex gap-2 max-w-md">
            <div className="flex-1">
              <Label htmlFor="new-subject" className="sr-only">New subject</Label>
              <Input
                id="new-subject"
                placeholder="e.g. Ghanaian Language (Twi)"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") void addSubject(); }}
              />
            </div>
            <Button onClick={addSubject} disabled={busy || !newName.trim()}>
              <Plus className="w-4 h-4 mr-1" />Add
            </Button>
          </div>
          {subjects.length === 0 ? (
            <p className="text-sm text-gray-500">
              No subjects yet. Add the standard GES subjects to get started, then add any others you teach.
            </p>
          ) : (
            <ul className="flex flex-wrap gap-2">
              {subjects.map((s) => (
                <li key={s.id} className="flex items-center gap-1 rounded-full border bg-gray-50 pl-3 pr-1 py-1 text-sm">
                  {s.name}
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-6 w-6 text-gray-400 hover:text-red-600"
                    aria-label={`Delete ${s.name}`}
                    onClick={() => removeSubject(s)}
                    disabled={busy}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Who teaches what</CardTitle>
          <CardDescription>
            Choose a teacher for each subject in a class. Teachers see these classes and subjects in their portal.
            The class teacher (set in Classes) can always take attendance and set work for their own class.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {classes.length === 0 || subjects.length === 0 ? (
            <p className="text-sm text-gray-500">Add classes and subjects first.</p>
          ) : (
            <>
              <div className="max-w-xs space-y-2">
                <Label>Class</Label>
                <Select value={classId} onValueChange={setClassId}>
                  <SelectTrigger><SelectValue placeholder="Pick a class" /></SelectTrigger>
                  <SelectContent>
                    {classes.map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b text-left text-gray-500">
                      <th className="pb-2 font-medium">Subject</th>
                      <th className="pb-2 font-medium">Teacher</th>
                    </tr>
                  </thead>
                  <tbody>
                    {subjects.map((s) => (
                      <tr key={s.id} className="border-b last:border-0">
                        <td className="py-2 font-medium text-gray-900">{s.name}</td>
                        <td className="py-2 w-72">
                          <Select
                            value={teacherFor.get(s.id) ?? "none"}
                            onValueChange={(v) => assign(s.id, v)}
                            disabled={busy}
                          >
                            <SelectTrigger aria-label={`Teacher for ${s.name}`}><SelectValue /></SelectTrigger>
                            <SelectContent>
                              <SelectItem value="none">Not assigned</SelectItem>
                              {teachers.map((t) => (
                                <SelectItem key={t.id} value={t.id}>{t.first_name} {t.last_name}</SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
