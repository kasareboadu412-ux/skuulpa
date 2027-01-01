"use client";

import { useEffect, useMemo, useState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { formatCurrency } from "@/lib/utils";
import { toast } from "sonner";
import { X, Upload, ClipboardPaste } from "lucide-react";
import {
  guessCsvColumns,
  parseMomoCsv,
  parseMomoSms,
  readCsv,
  type CsvColumns,
  type CsvField,
  type MomoRow,
} from "@/lib/momo-parse";

interface MatchStudent {
  id: string;
  name: string;
  class_name: string | null;
  admission_number: string | null;
  balance: number;
}
interface Allocation { student_id: string; amount: number }
interface RowMatch {
  row: number;
  confidence: "high" | "check" | "none";
  reason: string;
  allocations: Allocation[];
  candidates: MatchStudent[];
  duplicate: string | null;
}
interface ReviewRow extends MomoRow {
  match: RowMatch;
  allocations: Allocation[];
  include: boolean;
}

const FIELD_LABELS: Array<[CsvField, string]> = [
  ["date", "Date"],
  ["amount", "Amount"],
  ["credit", "Credit / money in"],
  ["debit", "Debit / money out"],
  ["reference", "Reference / message"],
  ["name", "Sender name"],
  ["phone", "Sender number"],
  ["transaction_id", "Transaction ID"],
  ["type", "Transaction type"],
  ["status", "Status"],
];

const SMS_EXAMPLE = `Payment received for GHS 650.00 from KWAME BOATENG 0244123456. Reference: Yaw Boateng. Transaction ID: 52018377461.`;

/** Paste MoMo SMS or upload a statement, match each payment to a child, record them in one go. */
export function MomoImportDialog({ onClose, onRecorded }: { onClose: () => void; onRecorded: () => void }) {
  const [mode, setMode] = useState<"sms" | "csv">("sms");
  const [smsText, setSmsText] = useState("");
  const [csv, setCsv] = useState<{ name: string; rows: string[][]; headerRow: number; columns: CsvColumns } | null>(null);
  const [skippedNote, setSkippedNote] = useState<string | null>(null);
  const [review, setReview] = useState<ReviewRow[] | null>(null);
  const [allStudents, setAllStudents] = useState<MatchStudent[]>([]);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ recorded: number; errors: Array<{ row: number; error: string }>; early_discounts: number } | null>(null);

  useEffect(() => {
    fetch("/api/students?status=active")
      .then((r) => r.json())
      .then((j) =>
        setAllStudents(
          ((j.data ?? []) as Array<{ id: string; first_name: string; last_name: string; admission_number: string | null; class?: { name: string } | null }>)
            .map((s) => ({ id: s.id, name: `${s.first_name} ${s.last_name}`, class_name: s.class?.name ?? null, admission_number: s.admission_number, balance: 0 }))
            .sort((a, b) => a.name.localeCompare(b.name))
        )
      )
      .catch(() => {});
  }, []);

  const loadFile = async (file: File) => {
    if (!/\.(csv|txt)$/i.test(file.name)) {
      toast.error("Save the statement as CSV first (in Excel: File → Save As → CSV).");
      return;
    }
    const rows = readCsv(await file.text());
    if (rows.length < 2) {
      toast.error("That file has no rows");
      return;
    }
    const { headerRow, columns } = guessCsvColumns(rows);
    setCsv({ name: file.name, rows, headerRow, columns });
  };

  const findPayments = async () => {
    let rows: MomoRow[] = [];
    if (mode === "sms") {
      const parsed = parseMomoSms(smsText);
      rows = parsed.rows;
      setSkippedNote(parsed.skipped.length ? `${parsed.skipped.length} message(s) weren't money received and were left out.` : null);
    } else if (csv) {
      if (csv.columns.amount === undefined && csv.columns.credit === undefined) {
        toast.error("Choose which column holds the amount");
        return;
      }
      const parsed = parseMomoCsv(csv.rows, csv.headerRow, csv.columns);
      rows = parsed.rows;
      setSkippedNote(parsed.skipped ? `${parsed.skipped} row(s) were money going out or had no amount, and were left out.` : null);
    }
    if (!rows.length) {
      toast.error("No incoming payments found");
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/fees/momo-import/match", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ rows }),
      });
      const body = await res.json();
      if (!res.ok) {
        toast.error(body.error || "Couldn't match the payments");
        return;
      }
      const matches = new Map((body.data as RowMatch[]).map((m) => [m.row, m]));
      setReview(
        rows.map((r) => {
          const m = matches.get(r.row)!;
          return { ...r, match: m, allocations: m.allocations, include: !m.duplicate && m.allocations.length > 0 };
        })
      );
    } catch {
      toast.error("Network error");
    } finally {
      setBusy(false);
    }
  };

  const setRow = (row: number, patch: Partial<ReviewRow>) =>
    setReview((rs) => rs?.map((r) => (r.row === row ? { ...r, ...patch } : r)) ?? rs);

  const chosen = useMemo(() => (review ?? []).filter((r) => r.include && r.allocations.length && !r.match.duplicate), [review]);
  const chosenTotal = chosen.reduce((s, r) => s + r.amount, 0);
  const splitOff = (r: ReviewRow) => Math.abs(r.allocations.reduce((s, a) => s + Number(a.amount || 0), 0) - r.amount) > 0.01;

  const record = async () => {
    const bad = chosen.find(splitOff);
    if (bad) {
      toast.error(`Row ${bad.row}: the split must add up to ${formatCurrency(bad.amount)}`);
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/fees/momo-import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          items: chosen.map((r) => ({
            row: r.row,
            amount: r.amount,
            date: r.date,
            reference: r.reference,
            sender_name: r.sender_name,
            sender_phone: r.sender_phone,
            transaction_id: r.transaction_id,
            network: r.network,
            allocations: r.allocations,
          })),
        }),
      });
      const body = await res.json();
      if (!res.ok) {
        toast.error(body.error || "Couldn't record the payments");
        return;
      }
      setResult(body.data);
      if (body.data.recorded) {
        toast.success(`${body.data.recorded} MoMo payment(s) recorded`);
      }
    } catch {
      toast.error("Network error");
    } finally {
      setBusy(false);
    }
  };

  // Refresh the Fees page only when leaving: refreshing now would close this window.
  const close = () => {
    if (result?.recorded) onRecorded();
    onClose();
  };

  const badge = (r: ReviewRow) => {
    if (r.match.duplicate) return <span className="rounded bg-gray-100 px-2 py-0.5 text-xs text-gray-600">Already recorded</span>;
    if (!r.allocations.length) return <span className="rounded bg-red-50 px-2 py-0.5 text-xs text-red-700">Choose a child</span>;
    if (r.match.confidence === "high") return <span className="rounded bg-green-50 px-2 py-0.5 text-xs text-green-700">Matched</span>;
    return <span className="rounded bg-amber-50 px-2 py-0.5 text-xs text-amber-700">Check</span>;
  };

  const studentLabel = (s: MatchStudent, withBalance: boolean) =>
    `${s.name}${s.class_name ? ` — ${s.class_name}` : ""}${withBalance ? ` (owes ${formatCurrency(s.balance)})` : ""}`;

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/50 p-4">
      <Card className="my-6 w-full max-w-5xl">
        <CardHeader className="flex flex-row items-start justify-between gap-4">
          <div>
            <CardTitle>Import MoMo payments</CardTitle>
            <CardDescription>
              Parents send MoMo to the school&apos;s number with their child&apos;s name as the reference. Paste the
              &ldquo;payment received&rdquo; messages or upload the MoMo statement, and Skuulr matches each payment to the child.
            </CardDescription>
          </div>
          <button onClick={close} aria-label="Close" className="text-gray-400 hover:text-gray-600">
            <X className="h-5 w-5" />
          </button>
        </CardHeader>
        <CardContent className="space-y-4">
          {result ? (
            <div className="space-y-3">
              <p className="text-sm">
                <span className="font-semibold">{result.recorded}</span> payment(s) recorded as confirmed, with receipts.
                {result.early_discounts > 0 && ` ${result.early_discounts} child(ren) also got the early-payment discount.`}
              </p>
              {result.errors.length > 0 && (
                <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">
                  <p className="mb-1 font-medium">Not recorded:</p>
                  {result.errors.map((e) => (
                    <p key={e.row}>Row {e.row}: {e.error}</p>
                  ))}
                </div>
              )}
              <div className="flex justify-end">
                <Button onClick={close}>Done</Button>
              </div>
            </div>
          ) : !review ? (
            <>
              <div className="flex gap-1 rounded-lg bg-gray-100 p-1 w-fit">
                <button
                  className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm ${mode === "sms" ? "bg-white shadow-sm font-medium" : "text-gray-600"}`}
                  onClick={() => setMode("sms")}
                >
                  <ClipboardPaste className="h-4 w-4" /> Paste SMS
                </button>
                <button
                  className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm ${mode === "csv" ? "bg-white shadow-sm font-medium" : "text-gray-600"}`}
                  onClick={() => setMode("csv")}
                >
                  <Upload className="h-4 w-4" /> Upload statement
                </button>
              </div>

              {mode === "sms" ? (
                <div className="space-y-2">
                  <p className="text-sm text-gray-600">
                    Copy the MoMo &ldquo;payment received&rdquo; messages from the school phone and paste them here, as many as you like.
                    Leave a blank line between messages if they run together.
                  </p>
                  <textarea
                    value={smsText}
                    onChange={(e) => setSmsText(e.target.value)}
                    rows={10}
                    placeholder={SMS_EXAMPLE}
                    className="w-full rounded-md border border-gray-300 p-3 font-mono text-xs focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>
              ) : (
                <div className="space-y-3">
                  <p className="text-sm text-gray-600">
                    Download the statement from your MoMo merchant portal and save it as CSV (in Excel: File → Save As → CSV).
                    Only money coming in is imported.
                  </p>
                  <input
                    type="file"
                    accept=".csv,.txt,text/csv"
                    onChange={(e) => e.target.files?.[0] && void loadFile(e.target.files[0])}
                    className="block text-sm"
                  />
                  {csv && (
                    <div className="rounded-lg border p-3 space-y-2">
                      <p className="text-sm font-medium">
                        {csv.name}: {csv.rows.length - csv.headerRow - 1} rows. Check the columns:
                      </p>
                      <div className="grid gap-2 sm:grid-cols-3">
                        {FIELD_LABELS.map(([field, label]) => (
                          <label key={field} className="text-xs text-gray-600">
                            {label}
                            <select
                              value={csv.columns[field] ?? ""}
                              onChange={(e) =>
                                setCsv({
                                  ...csv,
                                  columns: { ...csv.columns, [field]: e.target.value === "" ? undefined : Number(e.target.value) },
                                })
                              }
                              className="mt-0.5 block w-full rounded border border-gray-300 px-2 py-1 text-sm text-gray-900"
                            >
                              <option value="">—</option>
                              {csv.rows[csv.headerRow].map((h, i) => (
                                <option key={i} value={i}>{h || `Column ${i + 1}`}</option>
                              ))}
                            </select>
                          </label>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}

              <div className="flex justify-end gap-2">
                <Button variant="outline" onClick={onClose}>Cancel</Button>
                <Button onClick={() => void findPayments()} disabled={busy || (mode === "sms" ? !smsText.trim() : !csv)}>
                  {busy ? "Matching…" : "Find payments"}
                </Button>
              </div>
            </>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-gray-600">
                <span>{review.length} payment(s) found</span>
                <span className="text-green-700">{review.filter((r) => !r.match.duplicate && r.match.confidence === "high").length} matched</span>
                <span className="text-amber-700">{review.filter((r) => !r.match.duplicate && r.match.confidence === "check").length} to check</span>
                <span className="text-red-700">{review.filter((r) => !r.match.duplicate && !r.allocations.length).length} need a child</span>
                <span>{review.filter((r) => r.match.duplicate).length} already recorded</span>
              </div>
              {skippedNote && <p className="text-xs text-gray-500">{skippedNote}</p>}

              <div className="overflow-x-auto rounded-lg border">
                <table className="w-full text-sm">
                  <thead className="bg-gray-50 text-left text-xs text-gray-500">
                    <tr>
                      <th className="p-2"></th>
                      <th className="p-2">Date</th>
                      <th className="p-2 text-right">Amount</th>
                      <th className="p-2">From</th>
                      <th className="p-2">Reference</th>
                      <th className="p-2 min-w-[260px]">Child</th>
                    </tr>
                  </thead>
                  <tbody>
                    {review.map((r) => {
                      const suggested = new Set(r.match.candidates.map((c) => c.id));
                      const others = allStudents.filter((s) => !suggested.has(s.id));
                      const isSplit = r.allocations.length > 1;
                      return (
                        <tr key={r.row} className={`border-t align-top ${r.match.duplicate ? "opacity-50" : ""}`}>
                          <td className="p-2">
                            <input
                              type="checkbox"
                              aria-label={`Record row ${r.row}`}
                              checked={r.include && !r.match.duplicate && r.allocations.length > 0}
                              disabled={!!r.match.duplicate || !r.allocations.length}
                              onChange={(e) => setRow(r.row, { include: e.target.checked })}
                            />
                          </td>
                          <td className="p-2 whitespace-nowrap">{r.date ?? <span className="text-gray-400">today</span>}</td>
                          <td className="p-2 text-right font-medium whitespace-nowrap">{formatCurrency(r.amount)}</td>
                          <td className="p-2">
                            <div>{r.sender_name || <span className="text-gray-400">—</span>}</div>
                            <div className="text-xs text-gray-500">{r.sender_phone}</div>
                          </td>
                          <td className="p-2">
                            <div title={r.raw}>{r.reference || <span className="text-gray-400">none</span>}</div>
                            {r.transaction_id && <div className="text-xs text-gray-400">ID {r.transaction_id}</div>}
                          </td>
                          <td className="p-2 space-y-1">
                            <div className="flex items-center gap-2">
                              {badge(r)}
                              <span className="text-xs text-gray-500">{r.match.duplicate ?? r.match.reason}</span>
                            </div>
                            {!r.match.duplicate && (
                              <select
                                value={isSplit ? "__split" : r.allocations[0]?.student_id ?? ""}
                                onChange={(e) => {
                                  const v = e.target.value;
                                  if (v === "__split") setRow(r.row, { allocations: r.match.allocations, include: true });
                                  else setRow(r.row, { allocations: v ? [{ student_id: v, amount: r.amount }] : [], include: !!v });
                                }}
                                className="block w-full rounded border border-gray-300 px-2 py-1 text-sm"
                              >
                                <option value="">Choose a child…</option>
                                {r.match.allocations.length > 1 && <option value="__split">Split between {r.match.allocations.length} children</option>}
                                {r.match.candidates.length > 0 && (
                                  <optgroup label="Suggested">
                                    {r.match.candidates.map((c) => (
                                      <option key={c.id} value={c.id}>{studentLabel(c, true)}</option>
                                    ))}
                                  </optgroup>
                                )}
                                <optgroup label="All students">
                                  {others.map((s) => (
                                    <option key={s.id} value={s.id}>{studentLabel(s, false)}</option>
                                  ))}
                                </optgroup>
                              </select>
                            )}
                            {isSplit &&
                              r.allocations.map((a, i) => {
                                const st = r.match.candidates.find((c) => c.id === a.student_id);
                                return (
                                  <div key={a.student_id} className="flex items-center gap-2 text-xs">
                                    <span className="flex-1 truncate">{st ? st.name : "Child"}</span>
                                    <input
                                      type="number"
                                      min="0"
                                      step="0.01"
                                      value={a.amount}
                                      aria-label={`Amount for ${st?.name ?? "child"}`}
                                      onChange={(e) =>
                                        setRow(r.row, {
                                          allocations: r.allocations.map((x, j) => (j === i ? { ...x, amount: Number(e.target.value) } : x)),
                                        })
                                      }
                                      className="w-24 rounded border border-gray-300 px-1.5 py-0.5 text-right"
                                    />
                                  </div>
                                );
                              })}
                            {isSplit && splitOff(r) && <p className="text-xs text-red-600">Must add up to {formatCurrency(r.amount)}</p>}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <Button variant="ghost" onClick={() => setReview(null)}>← Back</Button>
                <Button onClick={() => void record()} disabled={busy || !chosen.length}>
                  {busy ? "Recording…" : `Record ${chosen.length} payment(s) · ${formatCurrency(chosenTotal)}`}
                </Button>
              </div>
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
