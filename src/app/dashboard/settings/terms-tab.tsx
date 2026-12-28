"use client";

import { useCallback, useEffect, useState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { formatDate } from "@/lib/utils";
import { toast } from "sonner";
import { CalendarPlus, CheckCircle2, Pencil, ArrowRightCircle } from "lucide-react";

interface Term {
  id: string;
  name: string;
  start_date: string;
  end_date: string;
  is_current: boolean | null;
}

interface Year {
  id: string;
  name: string;
  start_date: string;
  end_date: string;
  is_current: boolean | null;
  terms: Term[];
}

type Billing = { created: number; students: number } | null;

function billingMessage(billing: Billing) {
  if (!billing) return "";
  if (billing.created === 0) return " No new fees were needed.";
  return ` ${billing.created} fee charge${billing.created === 1 ? "" : "s"} added for ${billing.students} student${billing.students === 1 ? "" : "s"}.`;
}

/** Proposed next academic year, e.g. "2026/2027" → "2027/2028", dates shifted by a year. */
function nextYearDraft(latest: Year | undefined) {
  const shift = (d: string) => {
    const [y, m, day] = d.split("-");
    return `${Number(y) + 1}-${m}-${day}`;
  };
  if (!latest) {
    const y = new Date().getFullYear();
    return {
      name: `${y}/${y + 1}`,
      start_date: `${y}-09-01`,
      end_date: `${y + 1}-07-31`,
      terms: [
        { name: "1st Term", start_date: `${y}-09-01`, end_date: `${y}-12-15` },
        { name: "2nd Term", start_date: `${y + 1}-01-08`, end_date: `${y + 1}-04-10` },
        { name: "3rd Term", start_date: `${y + 1}-04-28`, end_date: `${y + 1}-07-31` },
      ],
    };
  }
  const m = latest.name.match(/^(\d{4})\s*[/-]\s*(\d{4})$/);
  const name = m ? `${Number(m[1]) + 1}/${Number(m[2]) + 1}` : "";
  return {
    name,
    start_date: shift(latest.start_date),
    end_date: shift(latest.end_date),
    terms: latest.terms.map((t) => ({ name: t.name, start_date: shift(t.start_date), end_date: shift(t.end_date) })),
  };
}

export function TermsTab() {
  const [years, setYears] = useState<Year[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const [switchTarget, setSwitchTarget] = useState<Term | null>(null);
  const [billStudents, setBillStudents] = useState(true);

  const [editTarget, setEditTarget] = useState<Term | null>(null);
  const [editForm, setEditForm] = useState({ name: "", start_date: "", end_date: "" });

  const [showNewYear, setShowNewYear] = useState(false);
  const [newYear, setNewYear] = useState(() => nextYearDraft(undefined));
  const [newYearCurrent, setNewYearCurrent] = useState(false);
  const [newYearBill, setNewYearBill] = useState(true);

  const [reloadKey, setReloadKey] = useState(0);
  const load = useCallback(() => setReloadKey((k) => k + 1), []);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/academic-years")
      .then(async (res) => ({ ok: res.ok, data: await res.json() }))
      .then(({ ok, data }) => {
        if (cancelled) return;
        if (ok) setYears(data.data ?? []);
        else toast.error(data.error || "Failed to load terms");
      })
      .catch(() => { if (!cancelled) toast.error("Network error"); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [reloadKey]);

  const allTerms = years.flatMap((y) => y.terms.map((t) => ({ ...t, yearName: y.name })));
  const current = allTerms.find((t) => t.is_current);
  const nextTerm = current
    ? [...allTerms].sort((a, b) => a.start_date.localeCompare(b.start_date)).find((t) => t.start_date > current.start_date)
    : undefined;

  const patchTerm = async (id: string, body: Record<string, unknown>) => {
    setSaving(true);
    try {
      const res = await fetch(`/api/terms/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error || "Failed to update term");
        return null;
      }
      void load();
      return data as { billing: Billing };
    } catch {
      toast.error("Network error");
      return null;
    } finally {
      setSaving(false);
    }
  };

  const confirmSwitch = async () => {
    if (!switchTarget) return;
    const result = await patchTerm(switchTarget.id, { make_current: true, bill_students: billStudents });
    if (!result) return;
    toast.success(`${switchTarget.name} is now the current term.${billingMessage(result.billing)}`);
    setSwitchTarget(null);
  };

  const saveEdit = async () => {
    if (!editTarget) return;
    if (!editForm.name.trim() || !editForm.start_date || !editForm.end_date) {
      toast.error("Name and both dates are required");
      return;
    }
    const result = await patchTerm(editTarget.id, editForm);
    if (!result) return;
    toast.success("Term updated");
    setEditTarget(null);
  };

  const openNewYear = () => {
    setNewYear(nextYearDraft(years[0]));
    setNewYearCurrent(false);
    setNewYearBill(true);
    setShowNewYear(true);
  };

  const createYear = async () => {
    setSaving(true);
    try {
      const res = await fetch("/api/academic-years", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...newYear, make_first_current: newYearCurrent, bill_students: newYearCurrent && newYearBill }),
      });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.error || "Failed to create academic year");
        return;
      }
      toast.success(
        `Academic year ${newYear.name} created.${newYearCurrent ? ` ${newYear.terms[0]?.name} is now current.` : ""}${billingMessage(data.billing)}`
      );
      setShowNewYear(false);
      void load();
    } catch {
      toast.error("Network error");
    } finally {
      setSaving(false);
    }
  };

  if (loading) return <p className="text-sm text-gray-500 py-6 text-center">Loading terms...</p>;

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="flex flex-row items-start justify-between gap-4">
          <div>
            <CardTitle>Current term</CardTitle>
            <CardDescription>
              New fees, attendance, homework and report cards all go to the current term.
            </CardDescription>
          </div>
          {nextTerm && (
            <Button onClick={() => { setBillStudents(true); setSwitchTarget(nextTerm); }}>
              <ArrowRightCircle className="w-4 h-4 mr-2" />Move to {nextTerm.name}
            </Button>
          )}
        </CardHeader>
        <CardContent>
          {current ? (
            <div className="flex flex-wrap items-center gap-3">
              <CheckCircle2 className="w-5 h-5 text-green-600" />
              <span className="font-semibold text-lg">{current.name}</span>
              <span className="text-gray-500">{current.yearName}</span>
              <span className="text-gray-500">·</span>
              <span className="text-gray-500">{formatDate(current.start_date)} – {formatDate(current.end_date)}</span>
            </div>
          ) : (
            <p className="text-sm text-amber-700">
              No term is set as current. Pick one below so fees and records go to the right term.
            </p>
          )}
          {current && !nextTerm && (
            <p className="text-sm text-gray-500 mt-3">
              This is the last term set up. When the year ends, start the next academic year below.
            </p>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row items-start justify-between gap-4">
          <div>
            <CardTitle>Academic years</CardTitle>
            <CardDescription>Each year&apos;s terms and their dates</CardDescription>
          </div>
          <Button variant="outline" onClick={openNewYear}>
            <CalendarPlus className="w-4 h-4 mr-2" />Start new academic year
          </Button>
        </CardHeader>
        <CardContent className="space-y-6">
          {years.length === 0 && (
            <p className="text-sm text-gray-500 py-6 text-center">No academic years yet.</p>
          )}
          {years.map((y) => (
            <div key={y.id}>
              <div className="flex items-center gap-2 mb-2">
                <h3 className="font-semibold">{y.name}</h3>
                {y.is_current && <Badge variant="success">Current year</Badge>}
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b text-left text-gray-500">
                      <th className="pb-2 font-medium">Term</th>
                      <th className="pb-2 font-medium">Starts</th>
                      <th className="pb-2 font-medium">Ends</th>
                      <th className="pb-2 font-medium">Status</th>
                      <th className="pb-2 font-medium text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {y.terms.map((t) => (
                      <tr key={t.id} className="border-b last:border-0">
                        <td className="py-2.5 font-medium text-gray-900">{t.name}</td>
                        <td className="py-2.5 text-gray-600">{formatDate(t.start_date)}</td>
                        <td className="py-2.5 text-gray-600">{formatDate(t.end_date)}</td>
                        <td className="py-2.5">{t.is_current ? <Badge variant="success">Current</Badge> : <span className="text-gray-400">—</span>}</td>
                        <td className="py-2.5">
                          <div className="flex justify-end gap-1">
                            {!t.is_current && (
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={() => {
                                  // Only suggest billing when moving forward in time.
                                  setBillStudents(!current || t.start_date > current.start_date);
                                  setSwitchTarget(t);
                                }}
                              >
                                Make current
                              </Button>
                            )}
                            <Button
                              variant="ghost"
                              size="icon"
                              aria-label={`Edit ${t.name}`}
                              onClick={() => {
                                setEditTarget(t);
                                setEditForm({ name: t.name, start_date: t.start_date, end_date: t.end_date });
                              }}
                            >
                              <Pencil className="w-4 h-4" />
                            </Button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ))}
        </CardContent>
      </Card>

      {/* Switch term */}
      <Dialog open={!!switchTarget} onOpenChange={(o) => !o && !saving && setSwitchTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Make {switchTarget?.name} the current term?</DialogTitle>
            <DialogDescription>
              From now on, new fees, attendance, homework and scores are recorded against {switchTarget?.name}.
              Past terms&apos; records are kept as they are.
            </DialogDescription>
          </DialogHeader>
          <label className="flex items-start gap-3 rounded-md border p-3 cursor-pointer">
            <input
              type="checkbox"
              className="h-4 w-4 mt-0.5"
              checked={billStudents}
              onChange={(e) => setBillStudents(e.target.checked)}
            />
            <span className="text-sm">
              <span className="font-medium block">Charge this term&apos;s fees to all active students</span>
              <span className="text-gray-500">
                Repeats each student&apos;s fees from the current term (bus and feeding only while they&apos;re still
                subscribed), plus their class fees. Anything already charged for {switchTarget?.name} isn&apos;t
                charged twice. Unpaid balances stay on each student&apos;s account.
              </span>
            </span>
          </label>
          <DialogFooter>
            <Button variant="outline" onClick={() => setSwitchTarget(null)} disabled={saving}>Cancel</Button>
            <Button onClick={confirmSwitch} disabled={saving}>{saving ? "Switching..." : `Make ${switchTarget?.name ?? "term"} current`}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Edit term */}
      <Dialog open={!!editTarget} onOpenChange={(o) => !o && !saving && setEditTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Edit term</DialogTitle>
            <DialogDescription>Change the term&apos;s name or dates.</DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="term-name">Name</Label>
              <Input id="term-name" value={editForm.name} onChange={(e) => setEditForm({ ...editForm, name: e.target.value })} />
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label htmlFor="term-start">Starts</Label>
                <Input id="term-start" type="date" value={editForm.start_date} onChange={(e) => setEditForm({ ...editForm, start_date: e.target.value })} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="term-end">Ends</Label>
                <Input id="term-end" type="date" value={editForm.end_date} onChange={(e) => setEditForm({ ...editForm, end_date: e.target.value })} />
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditTarget(null)} disabled={saving}>Cancel</Button>
            <Button onClick={saveEdit} disabled={saving}>{saving ? "Saving..." : "Save"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* New academic year */}
      <Dialog open={showNewYear} onOpenChange={(o) => !o && !saving && setShowNewYear(false)}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>Start a new academic year</DialogTitle>
            <DialogDescription>Dates are filled in from last year. Adjust them to your calendar.</DialogDescription>
          </DialogHeader>
          <div className="space-y-4 max-h-[60vh] overflow-y-auto pr-1">
            <div className="grid grid-cols-3 gap-3">
              <div className="space-y-2">
                <Label htmlFor="year-name">Name</Label>
                <Input id="year-name" placeholder="2027/2028" value={newYear.name} onChange={(e) => setNewYear({ ...newYear, name: e.target.value })} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="year-start">Starts</Label>
                <Input id="year-start" type="date" value={newYear.start_date} onChange={(e) => setNewYear({ ...newYear, start_date: e.target.value })} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="year-end">Ends</Label>
                <Input id="year-end" type="date" value={newYear.end_date} onChange={(e) => setNewYear({ ...newYear, end_date: e.target.value })} />
              </div>
            </div>
            <div className="space-y-2">
              <Label>Terms</Label>
              {newYear.terms.map((t, i) => (
                <div key={i} className="grid grid-cols-3 gap-3">
                  <Input
                    aria-label={`Term ${i + 1} name`}
                    value={t.name}
                    onChange={(e) => {
                      const terms = [...newYear.terms];
                      terms[i] = { ...t, name: e.target.value };
                      setNewYear({ ...newYear, terms });
                    }}
                  />
                  <Input
                    type="date"
                    aria-label={`Term ${i + 1} start`}
                    value={t.start_date}
                    onChange={(e) => {
                      const terms = [...newYear.terms];
                      terms[i] = { ...t, start_date: e.target.value };
                      setNewYear({ ...newYear, terms });
                    }}
                  />
                  <Input
                    type="date"
                    aria-label={`Term ${i + 1} end`}
                    value={t.end_date}
                    onChange={(e) => {
                      const terms = [...newYear.terms];
                      terms[i] = { ...t, end_date: e.target.value };
                      setNewYear({ ...newYear, terms });
                    }}
                  />
                </div>
              ))}
            </div>
            <label className="flex items-start gap-3 rounded-md border p-3 cursor-pointer">
              <input
                type="checkbox"
                className="h-4 w-4 mt-0.5"
                checked={newYearCurrent}
                onChange={(e) => setNewYearCurrent(e.target.checked)}
              />
              <span className="text-sm">
                <span className="font-medium block">Make {newYear.terms[0]?.name || "the first term"} current now</span>
                <span className="text-gray-500">Leave this off to set up the year in advance and switch later.</span>
              </span>
            </label>
            {newYearCurrent && (
              <label className="flex items-start gap-3 rounded-md border p-3 cursor-pointer">
                <input
                  type="checkbox"
                  className="h-4 w-4 mt-0.5"
                  checked={newYearBill}
                  onChange={(e) => setNewYearBill(e.target.checked)}
                />
                <span className="text-sm">
                  <span className="font-medium block">Charge the new term&apos;s fees to all active students</span>
                  <span className="text-gray-500">
                    Promote students to their new classes first, so each gets the right class fees.
                  </span>
                </span>
              </label>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowNewYear(false)} disabled={saving}>Cancel</Button>
            <Button onClick={createYear} disabled={saving}>{saving ? "Creating..." : "Create academic year"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
