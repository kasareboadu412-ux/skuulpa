"use client";

import { useState } from "react";
import { KeyRound } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";

/** The parent picks a PIN that no school has seen. */
export function ChangePinCard({ temporary, onChanged }: { temporary: boolean; onChanged: () => void }) {
  const [form, setForm] = useState({ current: "", next: "", again: "" });
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (form.next !== form.again) { setError("The two new PINs are not the same"); return; }
    setSaving(true);
    setError("");
    try {
      const res = await fetch("/api/parent/pin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ current_pin: form.current, new_pin: form.next }),
      });
      const data = await res.json();
      if (!res.ok) { setError(data.error || "Failed to change PIN"); return; }
      setForm({ current: "", next: "", again: "" });
      toast.success("PIN changed. Use the new one next time you sign in.");
      onChanged();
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
      <Input type="password" inputMode="numeric" autoComplete={autoComplete} maxLength={key === "current" ? 20 : 6} required
        value={form[key]} onChange={(e) => setForm({ ...form, [key]: e.target.value.replace(/\D/g, "") })} />
    </label>
  );

  return (
    <Card id="change-pin">
      <CardHeader className="pb-3">
        <CardTitle className="text-sm flex items-center gap-2"><KeyRound className="h-4 w-4 text-blue-600" />Change PIN</CardTitle>
      </CardHeader>
      <CardContent>
        <form onSubmit={submit} className="space-y-3">
          {temporary && <p className="text-sm text-muted-foreground">Your PIN was given to you by a school. Choose your own, so that only you know it.</p>}
          {field("current", "Current PIN", "current-password")}
          {field("next", "New PIN (6 digits)", "new-password")}
          {field("again", "New PIN again", "new-password")}
          {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
          <Button type="submit" size="sm" disabled={saving || !form.current || form.next.length < 6 || !form.again}>{saving ? "Saving..." : "Change PIN"}</Button>
        </form>
      </CardContent>
    </Card>
  );
}
