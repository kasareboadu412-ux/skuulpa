"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";

/** Owners and staff choose a password that nobody gave them. */
export function ChangePasswordDialog({ onClose }: { onClose: () => void }) {
  const [form, setForm] = useState({ current: "", next: "", again: "" });
  const [show, setShow] = useState(false);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (form.next !== form.again) { setError("The two new passwords are not the same"); return; }
    setSaving(true);
    setError("");
    try {
      const res = await fetch("/api/auth/password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ current_password: form.current, new_password: form.next }),
      });
      const data = await res.json();
      if (!res.ok) { setError(data.error || "Failed to change password"); return; }
      toast.success("Password changed. Your other devices are signed out.");
      onClose();
      if (!data.data?.signed_in) window.location.href = "/auth/login";
    } catch {
      setError("Network error. Please try again.");
    } finally {
      setSaving(false);
    }
  };

  const field = (key: keyof typeof form, label: string, autoComplete: string) => (
    <label className="block space-y-1 text-sm">
      <span className="font-medium">{label}</span>
      <Input type={show ? "text" : "password"} autoComplete={autoComplete} required value={form[key]} onChange={(e) => setForm({ ...form, [key]: e.target.value })} />
    </label>
  );

  return (
    <Dialog open onOpenChange={(o) => !o && !saving && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Change password</DialogTitle>
          <DialogDescription>Choose one that only you know. Your other devices will be signed out.</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-3">
          {field("current", "Current password", "current-password")}
          {field("next", "New password (8 characters or more)", "new-password")}
          {field("again", "New password again", "new-password")}
          <label className="flex items-center gap-2 text-sm text-gray-600">
            <input type="checkbox" checked={show} onChange={(e) => setShow(e.target.checked)} />Show passwords
          </label>
          {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
            <Button type="submit" disabled={saving || !form.current || form.next.length < 8 || !form.again}>{saving ? "Saving..." : "Change password"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
