"use client";

import { useEffect, useState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { formatCurrency, formatDate } from "@/lib/utils";
import { toast } from "sonner";
import { X } from "lucide-react";

interface LateFeeRun {
  term: { name: string; late_fee_date: string } | null;
  amount: number;
  due: boolean;
  overdue: Array<{ student_id: string; name: string; balance: number }>;
  charged: number;
}

/** Review who still owes after the due date, then charge the late fee. */
export function LateFeesDialog({ onClose, onCharged }: { onClose: () => void; onCharged: () => void }) {
  const [run, setRun] = useState<LateFeeRun | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [charging, setCharging] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/fees/late-fees")
      .then(async (res) => {
        const body = await res.json();
        if (cancelled) return;
        if (!res.ok) setError(body.error || "Couldn't load late fees");
        else setRun(body.data);
      })
      .catch(() => !cancelled && setError("Network error"));
    return () => {
      cancelled = true;
    };
  }, []);

  const charge = async () => {
    setCharging(true);
    try {
      const res = await fetch("/api/fees/late-fees", { method: "POST" });
      const body = await res.json();
      if (!res.ok) {
        toast.error(body.error || "Couldn't charge late fees");
        return;
      }
      toast.success(`Late fee charged to ${body.data.charged} student(s)`);
      onCharged();
      onClose();
    } catch {
      toast.error("Network error");
    } finally {
      setCharging(false);
    }
  };

  let message: string | null = null;
  if (run) {
    if (!run.term) message = "No current term is set. Set one in Settings → Terms.";
    else if (run.amount <= 0) message = "No late fee is set. Add one in Settings → Fee Settings.";
    else if (!run.due) message = `Late fees for ${run.term.name} start on ${formatDate(run.term.late_fee_date)}. You can change this date in Settings → Fee Settings.`;
    else if (run.overdue.length === 0) message = `Nobody owes a late fee for ${run.term.name}.`;
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <Card className="w-full max-w-lg max-h-[85vh] flex flex-col">
        <CardHeader className="flex flex-row items-start justify-between gap-4">
          <div>
            <CardTitle>Late fees</CardTitle>
            <CardDescription>
              {run?.term && run.due && run.amount > 0
                ? `Late fees for ${run.term.name} started on ${formatDate(run.term.late_fee_date)}. Each student below still owes and will be charged ${formatCurrency(run.amount)} once for this term.`
                : "Charge a one-off late fee to students who still owe when late fees start."}
            </CardDescription>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="text-gray-400 hover:text-gray-600">
            <X className="h-5 w-5" />
          </button>
        </CardHeader>
        <CardContent className="space-y-4 overflow-y-auto">
          {error && <p className="text-sm text-red-600">{error}</p>}
          {!run && !error && <div className="h-24 bg-gray-100 rounded animate-pulse" />}
          {message && <p className="text-sm text-gray-600">{message}</p>}
          {run && !message && (
            <ul className="divide-y rounded-md border text-sm">
              {run.overdue.map((o) => (
                <li key={o.student_id} className="flex justify-between px-3 py-2">
                  <span>{o.name}</span>
                  <span className="text-red-600">owes {formatCurrency(o.balance)}</span>
                </li>
              ))}
            </ul>
          )}
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={onClose}>
              {message ? "Close" : "Cancel"}
            </Button>
            {run && !message && (
              <Button onClick={charge} disabled={charging}>
                {charging
                  ? "Charging..."
                  : `Charge ${formatCurrency(run.amount)} to ${run.overdue.length} student${run.overdue.length === 1 ? "" : "s"}`}
              </Button>
            )}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
