"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toast } from "sonner";

async function post(url: string, body?: unknown) {
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body ?? {}) });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "Something went wrong");
  return data.data;
}

function Secret({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border bg-gray-50 p-3 text-sm">
      <p className="text-gray-500">{label}</p>
      <p className="font-mono text-lg font-semibold text-gray-900 select-all break-all">{value}</p>
    </div>
  );
}

/** For an owner who forgot their password. */
export function OwnerPasswordDialog({ school, onClose }: { school: { id: string; name: string }; onClose: () => void }) {
  const [result, setResult] = useState<{ email: string; temp_password: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const reset = async () => {
    setBusy(true);
    try { setResult(await post(`/api/super-admin/schools/${school.id}/reset-owner-password`)); }
    catch (e) { toast.error(e instanceof Error ? e.message : "Network error"); }
    finally { setBusy(false); }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Reset owner password</DialogTitle>
          <DialogDescription>
            {result
              ? "Give this to the owner. It won't be shown again."
              : <>The owner of <strong>{school.name}</strong> gets a temporary password, and their old one stops working. First make sure the request really comes from them.</>}
          </DialogDescription>
        </DialogHeader>
        {result && <><Secret label="Email" value={result.email} /><Secret label="Temporary password" value={result.temp_password} /></>}
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>{result ? "Done" : "Cancel"}</Button>
          {!result && <Button onClick={reset} disabled={busy}>{busy ? "Resetting..." : "Reset password"}</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** For parents with children at several schools, whose PIN no single school may reset. */
export function ParentPinDialog({ onClose }: { onClose: () => void }) {
  const [phone, setPhone] = useState("");
  const [result, setResult] = useState<{ phone: string; pin: string; children: string[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const reset = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try { setResult(await post("/api/super-admin/reset-parent-pin", { phone })); }
    catch (err) { toast.error(err instanceof Error ? err.message : "Network error"); }
    finally { setBusy(false); }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Reset a parent&rsquo;s PIN</DialogTitle>
          <DialogDescription>
            {result
              ? `Give this to the parent. It won't be shown again. It opens: ${result.children.join(", ")}.`
              : "For parents with children at more than one school. Other parents can ask their school. Make sure the request really comes from the parent."}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={reset} className="space-y-4">
          {result
            ? <Secret label={`New PIN for ${result.phone}`} value={result.pin} />
            : <label className="block space-y-1.5 text-sm"><span className="font-medium">Parent&rsquo;s phone number</span><Input type="tel" required value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="024 123 4567" /></label>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={busy}>{result ? "Done" : "Cancel"}</Button>
            {!result && <Button type="submit" disabled={busy}>{busy ? "Resetting..." : "Reset PIN"}</Button>}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
