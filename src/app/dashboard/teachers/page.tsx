"use client";

import { useCallback, useEffect, useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { formatDate } from "@/lib/utils";
import { toast } from "sonner";
import { Search, Plus, MoreHorizontal, Pencil, KeyRound, ShieldCheck, ShieldOff, PauseCircle, PlayCircle, UserX } from "lucide-react";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

interface Teacher {
  id: string;
  first_name: string;
  last_name: string;
  phone: string;
  email: string | null;
  employee_id: string | null;
  status: "active" | "suspended" | "terminated";
  created_at: string;
  role?: "proprietor" | "admin" | "teacher" | "accountant";
  has_login?: boolean;
  classes?: Array<{ id: string; name: string }>;
  teacher_subject_assignments?: Array<{ subject?: { name: string } | null }>;
}

export default function TeachersPage() {
  const [teachers, setTeachers] = useState<Teacher[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [showAddDialog, setShowAddDialog] = useState(false);
  const [saving, setSaving] = useState(false);
  const [credentialInfo, setCredentialInfo] = useState<{ email: string; password: string } | null>(null);
  const [addForm, setAddForm] = useState({
    first_name: "",
    last_name: "",
    phone: "",
    email: "",
    employee_id: "",
  });

  const [showRemoved, setShowRemoved] = useState(false);
  const [editTarget, setEditTarget] = useState<Teacher | null>(null);
  const [editForm, setEditForm] = useState({ first_name: "", last_name: "", phone: "", employee_id: "" });
  const [confirmAction, setConfirmAction] = useState<
    | { teacher: Teacher; kind: "suspend" | "reactivate" | "remove" | "make_admin" | "make_teacher" | "make_accountant" | "reset_password" }
    | null
  >(null);
  const [credentialTitle, setCredentialTitle] = useState("Teacher login credentials");

  const loadTeachers = useCallback(async () => {
    try {
      const res = await fetch("/api/teachers");
      const data = await res.json();
      if (res.ok) setTeachers(data.data ?? []);
      else toast.error(data.error || "Failed to load teachers");
    } catch {
      toast.error("Network error");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void loadTeachers(); }, [loadTeachers]);

  const handleAdd = async () => {
    if (!addForm.first_name.trim() || !addForm.last_name.trim() || !addForm.phone.trim()) {
      toast.error("First name, last name, and phone are required");
      return;
    }
    setSaving(true);
    try {
      const res = await fetch("/api/teachers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          first_name: addForm.first_name.trim(),
          last_name: addForm.last_name.trim(),
          phone: addForm.phone.trim().replace(/\s+/g, ""),
          email: addForm.email.trim() || null,
          employee_id: addForm.employee_id.trim() || null,
          status: "active",
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error || "Failed to add teacher");
        return;
      }
      toast.success("Teacher added");
      setShowAddDialog(false);
      if (data.temp_password && addForm.email) {
        setCredentialTitle("Teacher login credentials");
        setCredentialInfo({ email: addForm.email.trim().toLowerCase(), password: data.temp_password });
      }
      setAddForm({ first_name: "", last_name: "", phone: "", email: "", employee_id: "" });
      void loadTeachers();
    } catch {
      toast.error("Network error");
    } finally {
      setSaving(false);
    }
  };

  const openEdit = (t: Teacher) => {
    setEditTarget(t);
    setEditForm({ first_name: t.first_name, last_name: t.last_name, phone: t.phone ?? "", employee_id: t.employee_id ?? "" });
  };

  const patchTeacher = async (id: string, body: Record<string, unknown>, success: string) => {
    setSaving(true);
    try {
      const res = await fetch(`/api/teachers/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error || "Failed to update teacher");
        return false;
      }
      toast.success(success);
      void loadTeachers();
      return true;
    } catch {
      toast.error("Network error");
      return false;
    } finally {
      setSaving(false);
    }
  };

  const handleEditSave = async () => {
    if (!editTarget) return;
    if (!editForm.first_name.trim() || !editForm.last_name.trim() || !editForm.phone.trim()) {
      toast.error("First name, last name, and phone are required");
      return;
    }
    const ok = await patchTeacher(editTarget.id, editForm, "Teacher updated");
    if (ok) setEditTarget(null);
  };

  const runConfirmed = async () => {
    if (!confirmAction) return;
    const { teacher, kind } = confirmAction;
    const name = `${teacher.first_name} ${teacher.last_name}`;

    if (kind === "reset_password") {
      setSaving(true);
      try {
        const res = await fetch(`/api/teachers/${teacher.id}/reset-password`, { method: "POST" });
        const data = await res.json();
        if (!res.ok) {
          toast.error(data.error || "Failed to reset password");
          return;
        }
        setConfirmAction(null);
        setCredentialTitle(`New password for ${name}`);
        setCredentialInfo({ email: data.data.email ?? "", password: data.data.temp_password });
      } catch {
        toast.error("Network error");
      } finally {
        setSaving(false);
      }
      return;
    }

    const map = {
      suspend: [{ status: "suspended" }, `${name} suspended`],
      reactivate: [{ status: "active" }, `${name} reactivated`],
      remove: [{ status: "terminated" }, `${name} removed`],
      make_admin: [{ role: "admin" }, `${name} is now an admin`],
      make_teacher: [{ role: "teacher" }, `${name} is now a teacher`],
      make_accountant: [{ role: "accountant" }, `${name} is now the accountant`],
    } as const;
    const [body, msg] = map[kind];
    const ok = await patchTeacher(teacher.id, body, msg);
    if (ok) setConfirmAction(null);
  };

  const confirmCopy: Record<string, { title: string; text: string; button: string; danger?: boolean }> = {
    suspend: {
      title: "Suspend this teacher?",
      text: "They will be signed out of the teacher portal and can't log in until you reactivate them. Their classes and records stay as they are.",
      button: "Suspend",
      danger: true,
    },
    reactivate: { title: "Reactivate this teacher?", text: "They will be able to log in again.", button: "Reactivate" },
    remove: {
      title: "Remove this teacher?",
      text: "They lose access, are taken off any classes they lead, and stop counting toward your plan. Their past attendance, homework and scores are kept. You can reactivate them later.",
      button: "Remove",
      danger: true,
    },
    make_admin: {
      title: "Make this teacher an admin?",
      text: "Admins can use the school dashboard: students, fees, staff and settings.",
      button: "Make admin",
    },
    make_accountant: {
      title: "Make this person an accountant?",
      text: "Accountants use the school dashboard for money only: fees, MoMo imports, accounting, payroll and reports. They can't change students, staff or settings.",
      button: "Make accountant",
    },
    make_teacher: {
      title: "Change this person to a teacher?",
      text: "They will lose access to the school dashboard and use the teacher portal only.",
      button: "Make teacher",
    },
    reset_password: {
      title: "Reset this teacher's password?",
      text: "Their current password stops working. You'll see a new temporary password to give them.",
      button: "Reset password",
    },
  };

  const filtered = teachers.filter(
    (t) =>
      (showRemoved || t.status !== "terminated") &&
      `${t.first_name} ${t.last_name} ${t.phone} ${t.employee_id ?? ""}`.toLowerCase().includes(search.toLowerCase())
  );
  const removedCount = teachers.filter((t) => t.status === "terminated").length;

  if (loading) {
    return (
      <div className="p-8 animate-pulse space-y-4">
        <div className="h-8 bg-gray-200 rounded w-48" />
        <div className="h-64 bg-gray-200 rounded" />
      </div>
    );
  }

  const activeCount = teachers.filter((t) => t.status === "active").length;
  const subjectCount = new Set(
    teachers.flatMap((t) => (t.teacher_subject_assignments ?? []).map((tsa) => tsa.subject?.name).filter(Boolean))
  ).size;

  return (
    <div className="p-6 space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-3xl font-bold">Teachers</h1>
          <p className="text-gray-500 mt-1">Manage teaching staff, attendance, and performance</p>
        </div>
        <Dialog open={showAddDialog} onOpenChange={setShowAddDialog}>
          <DialogTrigger asChild>
            <Button><Plus className="w-4 h-4 mr-2" />Add Teacher</Button>
          </DialogTrigger>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Add Teacher</DialogTitle>
              <DialogDescription>Enter the teacher&apos;s details to add them to the system</DialogDescription>
            </DialogHeader>
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label>First Name</Label>
                  <Input value={addForm.first_name} onChange={(e) => setAddForm({ ...addForm, first_name: e.target.value })} />
                </div>
                <div className="space-y-2">
                  <Label>Last Name</Label>
                  <Input value={addForm.last_name} onChange={(e) => setAddForm({ ...addForm, last_name: e.target.value })} />
                </div>
              </div>
              <div className="space-y-2">
                <Label>Phone</Label>
                <Input type="tel" value={addForm.phone} onChange={(e) => setAddForm({ ...addForm, phone: e.target.value })} />
              </div>
              <div className="space-y-2">
                <Label>Email</Label>
                <Input type="email" value={addForm.email} onChange={(e) => setAddForm({ ...addForm, email: e.target.value })} />
                <p className="text-xs text-gray-500">
                  If provided, a login account is created. You&apos;ll see a temporary password to share with the teacher.
                </p>
              </div>
              <div className="space-y-2">
                <Label>Employee ID</Label>
                <Input value={addForm.employee_id} onChange={(e) => setAddForm({ ...addForm, employee_id: e.target.value })} />
              </div>
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setShowAddDialog(false)} disabled={saving}>Cancel</Button>
              <Button onClick={handleAdd} disabled={saving}>{saving ? "Adding..." : "Add Teacher"}</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        <Dialog open={!!credentialInfo} onOpenChange={(o) => !o && setCredentialInfo(null)}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{credentialTitle}</DialogTitle>
              <DialogDescription>
                Share these credentials with the teacher. They can change the password after signing in.
                This is the only time the password will be shown.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-3">
              <div>
                <Label className="text-xs text-gray-500">Email</Label>
                <Input value={credentialInfo?.email ?? ""} readOnly />
              </div>
              <div>
                <Label className="text-xs text-gray-500">Temporary password</Label>
                <Input value={credentialInfo?.password ?? ""} readOnly className="font-mono" />
              </div>
            </div>
            <DialogFooter>
              <Button
                onClick={() => {
                  if (!credentialInfo) return;
                  void navigator.clipboard
                    .writeText(`Email: ${credentialInfo.email}\nPassword: ${credentialInfo.password}`)
                    .then(() => toast.success("Credentials copied"))
                    .catch(() => toast.error("Couldn't copy. Select and copy manually."));
                }}
              >
                Copy
              </Button>
              <Button variant="outline" onClick={() => setCredentialInfo(null)}>Done</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>

      <div className="flex flex-wrap items-center gap-4">
        <div className="relative max-w-md flex-1 min-w-[240px]">
          <Search className="absolute left-3 top-2.5 h-4 w-4 text-gray-400" />
          <Input placeholder="Search teachers..." className="pl-10" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        {removedCount > 0 && (
          <label className="flex items-center gap-2 text-sm text-gray-600 cursor-pointer">
            <input
              type="checkbox"
              className="h-4 w-4"
              checked={showRemoved}
              onChange={(e) => setShowRemoved(e.target.checked)}
            />
            Show removed staff ({removedCount})
          </label>
        )}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm font-medium text-gray-500">Total Teachers</CardTitle></CardHeader>
          <CardContent><p className="text-3xl font-bold">{teachers.length - removedCount}</p></CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm font-medium text-gray-500">Active</CardTitle></CardHeader>
          <CardContent><p className="text-3xl font-bold text-green-600">{activeCount}</p></CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm font-medium text-gray-500">Subjects Taught</CardTitle></CardHeader>
          <CardContent><p className="text-3xl font-bold">{subjectCount}</p></CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-lg">All Teachers ({filtered.length})</CardTitle>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Employee ID</TableHead>
                <TableHead>Phone</TableHead>
                <TableHead>Email</TableHead>
                <TableHead>Classes</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Joined</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {filtered.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={8} className="text-center py-8 text-gray-500">No teachers yet. Click &ldquo;Add Teacher&rdquo; to get started.</TableCell>
                </TableRow>
              ) : (
                filtered.map((teacher) => (
                  <TableRow key={teacher.id}>
                    <TableCell className="font-medium">
                      <div className="flex items-center gap-3">
                        <div className="w-8 h-8 rounded-full bg-blue-100 flex items-center justify-center text-sm font-semibold text-blue-700">
                          {teacher.first_name[0]}{teacher.last_name[0]}
                        </div>
                        <span>{teacher.first_name} {teacher.last_name}</span>
                        {teacher.role === "proprietor" && <Badge variant="secondary">Owner</Badge>}
                        {teacher.role === "admin" && <Badge variant="secondary">Admin</Badge>}
                        {teacher.role === "accountant" && <Badge variant="secondary">Accountant</Badge>}
                      </div>
                    </TableCell>
                    <TableCell>{teacher.employee_id ?? "—"}</TableCell>
                    <TableCell>{teacher.phone}</TableCell>
                    <TableCell>{teacher.email ?? "—"}</TableCell>
                    <TableCell>{(teacher.classes ?? []).map((c) => c.name).join(", ") || "—"}</TableCell>
                    <TableCell>
                      <Badge variant={teacher.status === "active" ? "success" : teacher.status === "suspended" ? "warning" : "danger"}>
                        {teacher.status === "terminated" ? "removed" : teacher.status}
                      </Badge>
                    </TableCell>
                    <TableCell>{formatDate(teacher.created_at)}</TableCell>
                    <TableCell className="text-right">
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button variant="ghost" size="sm" aria-label={`Actions for ${teacher.first_name} ${teacher.last_name}`}>
                            <MoreHorizontal className="w-4 h-4" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem onSelect={() => openEdit(teacher)}>
                            <Pencil className="w-4 h-4 mr-2" />Edit details
                          </DropdownMenuItem>
                          {teacher.has_login && (
                            <DropdownMenuItem onSelect={() => setConfirmAction({ teacher, kind: "reset_password" })}>
                              <KeyRound className="w-4 h-4 mr-2" />Reset password
                            </DropdownMenuItem>
                          )}
                          {teacher.role !== "proprietor" && (
                            <>
                              {teacher.has_login && teacher.status === "active" && (
                                <>
                                  {teacher.role !== "admin" && (
                                    <DropdownMenuItem onSelect={() => setConfirmAction({ teacher, kind: "make_admin" })}>
                                      <ShieldCheck className="w-4 h-4 mr-2" />Make admin
                                    </DropdownMenuItem>
                                  )}
                                  {teacher.role !== "accountant" && (
                                    <DropdownMenuItem onSelect={() => setConfirmAction({ teacher, kind: "make_accountant" })}>
                                      <ShieldCheck className="w-4 h-4 mr-2" />Make accountant
                                    </DropdownMenuItem>
                                  )}
                                  {(teacher.role === "admin" || teacher.role === "accountant") && (
                                    <DropdownMenuItem onSelect={() => setConfirmAction({ teacher, kind: "make_teacher" })}>
                                      <ShieldOff className="w-4 h-4 mr-2" />Make teacher
                                    </DropdownMenuItem>
                                  )}
                                </>
                              )}
                              <DropdownMenuSeparator />
                              {teacher.status === "active" ? (
                                <DropdownMenuItem onSelect={() => setConfirmAction({ teacher, kind: "suspend" })}>
                                  <PauseCircle className="w-4 h-4 mr-2" />Suspend
                                </DropdownMenuItem>
                              ) : (
                                <DropdownMenuItem onSelect={() => setConfirmAction({ teacher, kind: "reactivate" })}>
                                  <PlayCircle className="w-4 h-4 mr-2" />Reactivate
                                </DropdownMenuItem>
                              )}
                              {teacher.status !== "terminated" && (
                                <DropdownMenuItem
                                  className="text-red-600 focus:text-red-700"
                                  onSelect={() => setConfirmAction({ teacher, kind: "remove" })}
                                >
                                  <UserX className="w-4 h-4 mr-2" />Remove
                                </DropdownMenuItem>
                              )}
                            </>
                          )}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Dialog open={!!editTarget} onOpenChange={(o) => !o && setEditTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Edit teacher</DialogTitle>
            <DialogDescription>
              Update {editTarget?.first_name}&apos;s details. Their login email can&apos;t be changed here.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label htmlFor="edit-first">First Name</Label>
                <Input id="edit-first" value={editForm.first_name} onChange={(e) => setEditForm({ ...editForm, first_name: e.target.value })} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="edit-last">Last Name</Label>
                <Input id="edit-last" value={editForm.last_name} onChange={(e) => setEditForm({ ...editForm, last_name: e.target.value })} />
              </div>
            </div>
            <div className="space-y-2">
              <Label htmlFor="edit-phone">Phone</Label>
              <Input id="edit-phone" type="tel" value={editForm.phone} onChange={(e) => setEditForm({ ...editForm, phone: e.target.value })} />
            </div>
            <div className="space-y-2">
              <Label htmlFor="edit-emp">Employee ID</Label>
              <Input id="edit-emp" value={editForm.employee_id} onChange={(e) => setEditForm({ ...editForm, employee_id: e.target.value })} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditTarget(null)} disabled={saving}>Cancel</Button>
            <Button onClick={handleEditSave} disabled={saving}>{saving ? "Saving..." : "Save changes"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!confirmAction} onOpenChange={(o) => !o && !saving && setConfirmAction(null)}>
        <DialogContent>
          {confirmAction && (
            <>
              <DialogHeader>
                <DialogTitle>{confirmCopy[confirmAction.kind].title}</DialogTitle>
                <DialogDescription>
                  <span className="font-medium text-gray-900">
                    {confirmAction.teacher.first_name} {confirmAction.teacher.last_name}
                  </span>
                  {" — "}
                  {confirmCopy[confirmAction.kind].text}
                </DialogDescription>
              </DialogHeader>
              <DialogFooter>
                <Button variant="outline" onClick={() => setConfirmAction(null)} disabled={saving}>Cancel</Button>
                <Button
                  variant={confirmCopy[confirmAction.kind].danger ? "destructive" : "default"}
                  onClick={runConfirmed}
                  disabled={saving}
                >
                  {saving ? "Working..." : confirmCopy[confirmAction.kind].button}
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
