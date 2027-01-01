"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { formatCurrency } from "@/lib/utils";
import { toast } from "sonner";

export interface ReversiblePayment { id: string; amount: number; studentName: string; status: "confirmed" | "pending" }

/** Take a payment off a pupil's bill. The payment stays in the ledger with who did it and why. */
export function ReversePaymentDialog({ payment, onClose, onDone }: { payment: ReversiblePayment; onClose: () => void; onDone: () => void }) {
  const confirmed = payment.status === "confirmed";
  const [status, setStatus] = useState<"refunded" | "failed">(confirmed ? "refunded" : "failed");
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);

  const save = async () => {
    setSaving(true);
    try {
      const res = await fetch(`/api/fees/payments/${payment.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status, reason }),
      });
      const data = await res.json();
      if (!res.ok) { toast.error(data.error || "Failed to save"); return; }
      toast.success(status === "refunded" ? "Payment marked as refunded" : "Payment voided");
      if (Number(data.early_discount_removed) > 0) {
        toast.info(`Early payment discount of ${formatCurrency(Number(data.early_discount_removed))} taken back, as the bill is no longer cleared`);
      }
      onDone();
      onClose();
    } catch {
      toast.error("Network error");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && !saving && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{confirmed ? "Refund or void payment" : "Void payment"}</DialogTitle>
          <DialogDescription>
            {formatCurrency(payment.amount)} from {payment.studentName}. It will no longer count towards their fees.
          </DialogDescription>
        </DialogHeader>
        {confirmed && (
          <fieldset className="space-y-2 text-sm">
            <legend className="sr-only">What happened</legend>
            {([["refunded", "The money was given back", "Skuulr only records this. Pay the family back yourself."], ["failed", "It was recorded by mistake", "The money never came in, or it was entered twice."]] as const).map(([value, label, hint]) => (
              <label key={value} className="flex gap-3 rounded-lg border p-3 cursor-pointer">
                <input type="radio" name="reverse" className="mt-1" checked={status === value} onChange={() => setStatus(value)} />
                <span><span className="font-medium text-gray-900">{label}</span><span className="block text-gray-500">{hint}</span></span>
              </label>
            ))}
          </fieldset>
        )}
        <label className="space-y-1.5 text-sm block">
          <span className="font-medium text-gray-900">Reason (optional)</span>
          <Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} />
        </label>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button variant="destructive" onClick={save} disabled={saving}>
            {saving ? "Saving..." : status === "refunded" ? "Mark as refunded" : "Void payment"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export interface FeeLine { id: string; name: string; term: string; amount: number; hasPayment: boolean }

/** One pupil's fees, each with a way to take it off if it was assigned by mistake. */
export function StudentFeesDialog({ studentName, lines, onClose, onRemoved }: { studentName: string; lines: FeeLine[]; onClose: () => void; onRemoved: () => void }) {
  const [asking, setAsking] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);

  const remove = async (id: string) => {
    setRemoving(true);
    try {
      const res = await fetch(`/api/fees/assignments/${id}`, { method: "DELETE" });
      const data = await res.json();
      if (!res.ok) { toast.error(data.error || "Failed to remove the fee"); return; }
      toast.success("Fee removed");
      setAsking(null);
      onRemoved();
    } catch {
      toast.error("Network error");
    } finally {
      setRemoving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Fees for {studentName}</DialogTitle>
          <DialogDescription>Remove a fee that was assigned by mistake. A fee with a payment against it can&rsquo;t be removed until that payment is refunded or voided.</DialogDescription>
        </DialogHeader>
        <ul className="divide-y max-h-[50vh] overflow-y-auto text-sm">
          {lines.map((l) => (
            <li key={l.id} className="flex items-center justify-between gap-3 py-3">
              <div className="min-w-0">
                <p className="font-medium text-gray-900">{l.name}</p>
                <p className="text-gray-500">{l.term} · {formatCurrency(l.amount)}</p>
              </div>
              {l.hasPayment ? (
                <span className="text-xs text-gray-500 shrink-0">Has a payment</span>
              ) : asking === l.id ? (
                <div className="flex gap-1 shrink-0">
                  <Button size="sm" variant="outline" disabled={removing} onClick={() => setAsking(null)}>Keep</Button>
                  <Button size="sm" variant="destructive" disabled={removing} onClick={() => remove(l.id)}>{removing ? "Removing..." : "Yes, remove"}</Button>
                </div>
              ) : (
                <Button size="sm" variant="outline" className="shrink-0" aria-label={`Remove ${l.name}`} onClick={() => setAsking(l.id)}>Remove</Button>
              )}
            </li>
          ))}
          {lines.length === 0 && <li className="py-6 text-center text-gray-500">No fees.</li>}
        </ul>
      </DialogContent>
    </Dialog>
  );
}
