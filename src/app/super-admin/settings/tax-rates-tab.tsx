"use client";

import { useEffect, useState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Loader2, Plus, RotateCcw, Save, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { calculatePAYE, type TaxRates } from "@/lib/ghana-payroll";
import { formatCurrency, formatDate } from "@/lib/utils";

/** Editable form values: percentages and amounts as typed. */
interface Form {
  ssnitEmployee: string;
  ssnitEmployer: string;
  bands: Array<{ width: string; rate: string }>; // last band's width is ignored
  effectiveFrom: string;
  source: string;
}

const toPct = (f: number) => String(Math.round(f * 100000) / 1000);

function toForm(r: TaxRates): Form {
  return {
    ssnitEmployee: toPct(r.ssnit_employee_rate),
    ssnitEmployer: toPct(r.ssnit_employer_rate),
    bands: r.paye_bands.map((b) => ({ width: b.width === null ? "" : String(b.width), rate: toPct(b.rate) })),
    effectiveFrom: r.effective_from,
    source: r.source,
  };
}

function toRates(f: Form): TaxRates {
  return {
    ssnit_employee_rate: Number(f.ssnitEmployee) / 100,
    ssnit_employer_rate: Number(f.ssnitEmployer) / 100,
    paye_bands: f.bands.map((b, i) => ({
      width: i === f.bands.length - 1 ? null : Number(b.width),
      rate: Number(b.rate) / 100,
    })),
    effective_from: f.effectiveFrom,
    source: f.source.trim(),
  };
}

const SAMPLE_INCOMES = [1000, 3000, 10000];

/** Ghana payroll tax rates used by every school's payroll. */
export function TaxRatesTab() {
  const [form, setForm] = useState<Form | null>(null);
  const [defaults, setDefaults] = useState<TaxRates | null>(null);
  const [meta, setMeta] = useState<{ updated_at?: string | null; updated_by?: string | null }>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/super-admin/tax-rates")
      .then(async (res) => {
        const body = await res.json();
        if (cancelled) return;
        if (!res.ok) return setError(body.error || "Couldn't load tax rates");
        setForm(toForm(body.data));
        setDefaults(body.defaults);
        setMeta({ updated_at: body.data.updated_at, updated_by: body.data.updated_by });
      })
      .catch(() => !cancelled && setError("Network error"));
    return () => {
      cancelled = true;
    };
  }, []);

  if (error) return <p className="text-sm text-red-600 mt-4">{error}</p>;
  if (!form) return <div className="h-64 mt-4 bg-gray-100 rounded-xl animate-pulse" />;

  const setBand = (i: number, key: "width" | "rate", v: string) =>
    setForm({ ...form, bands: form.bands.map((b, j) => (j === i ? { ...b, [key]: v } : b)) });
  const addBand = () => {
    const bands = [...form.bands];
    bands.splice(bands.length - 1, 0, { width: "", rate: "" });
    setForm({ ...form, bands });
  };
  const removeBand = (i: number) => setForm({ ...form, bands: form.bands.filter((_, j) => j !== i) });

  const preview = toRates(form);
  const starts = form.bands.map((_, i) =>
    form.bands.slice(0, i).reduce((sum, b) => sum + (Number(b.width) || 0), 0)
  );
  const ranges = form.bands.map((b, i) =>
    i === form.bands.length - 1
      ? `above ${formatCurrency(starts[i])}`
      : `${formatCurrency(starts[i])} – ${formatCurrency(starts[i] + (Number(b.width) || 0))}`
  );

  const save = async () => {
    if (!confirm("Save these rates? Every school's payroll will use them from now on.")) return;
    setSaving(true);
    try {
      const res = await fetch("/api/super-admin/tax-rates", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(toRates(form)),
      });
      const body = await res.json();
      if (!res.ok) {
        toast.error(body.error || "Couldn't save rates");
        return;
      }
      setForm(toForm(body.data));
      setMeta({ updated_at: body.data.updated_at, updated_by: body.data.updated_by });
      toast.success("Tax rates saved. All schools now use them.");
    } catch {
      toast.error("Network error");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="mt-4 space-y-4">
      <Card>
        <CardHeader>
          <CardTitle>Ghana payroll tax rates</CardTitle>
          <CardDescription>
            Used for every school&apos;s payslips. When GRA or SSNIT announce new rates, update them here and save;
            payroll run from then on uses the new rates. Payroll already posted is not changed.
            {meta.updated_at
              ? ` Last changed ${formatDate(meta.updated_at)}${meta.updated_by ? ` by ${meta.updated_by}` : ""}.`
              : " Currently the built-in GRA 2024 rates."}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 max-w-xl">
            <div className="space-y-2">
              <Label htmlFor="ssnitEmployee">SSNIT, employee (% of basic salary)</Label>
              <Input id="ssnitEmployee" type="number" step="0.1" value={form.ssnitEmployee}
                onChange={(e) => setForm({ ...form, ssnitEmployee: e.target.value })} />
            </div>
            <div className="space-y-2">
              <Label htmlFor="ssnitEmployer">SSNIT, employer (% of basic salary)</Label>
              <Input id="ssnitEmployer" type="number" step="0.1" value={form.ssnitEmployer}
                onChange={(e) => setForm({ ...form, ssnitEmployer: e.target.value })} />
            </div>
          </div>

          <div className="space-y-2">
            <Label>PAYE monthly bands (on chargeable income, after SSNIT)</Label>
            <p className="text-xs text-gray-500">Enter them as GRA publishes them: the first GH₵ amount, then each next amount, and the rate for each.</p>
            <div className="rounded-md border divide-y max-w-2xl">
              <div className="grid grid-cols-[1fr_8rem_6rem_2.5rem] gap-2 px-3 py-2 text-xs font-medium text-gray-500">
                <span>Income range</span><span>Amount (GH₵)</span><span>Rate (%)</span><span />
              </div>
              {form.bands.map((b, i) => {
                const last = i === form.bands.length - 1;
                return (
                  <div key={i} className="grid grid-cols-[1fr_8rem_6rem_2.5rem] gap-2 px-3 py-2 items-center text-sm">
                    <span className="text-gray-600">{i === 0 ? "First" : last ? "Rest" : "Next"} · {ranges[i]}</span>
                    {last ? <span className="text-xs text-gray-400">everything above</span> : (
                      <Input aria-label={`Band ${i + 1} amount`} type="number" value={b.width}
                        onChange={(e) => setBand(i, "width", e.target.value)} />
                    )}
                    <Input aria-label={`Band ${i + 1} rate`} type="number" step="0.5" value={b.rate}
                      onChange={(e) => setBand(i, "rate", e.target.value)} />
                    {!last && form.bands.length > 2 ? (
                      <Button variant="ghost" size="icon" aria-label={`Remove band ${i + 1}`} onClick={() => removeBand(i)}>
                        <Trash2 className="h-4 w-4 text-red-500" />
                      </Button>
                    ) : <span />}
                  </div>
                );
              })}
            </div>
            <Button variant="outline" size="sm" onClick={addBand}><Plus className="h-4 w-4 mr-1" />Add band</Button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 max-w-xl">
            <div className="space-y-2">
              <Label htmlFor="effectiveFrom">In effect from</Label>
              <Input id="effectiveFrom" type="date" value={form.effectiveFrom}
                onChange={(e) => setForm({ ...form, effectiveFrom: e.target.value })} />
            </div>
            <div className="space-y-2">
              <Label htmlFor="source">Source</Label>
              <Input id="source" placeholder="e.g. GRA 2026 monthly PAYE table" value={form.source}
                onChange={(e) => setForm({ ...form, source: e.target.value })} />
            </div>
          </div>

          <div className="rounded-md bg-gray-50 border p-3 text-sm max-w-xl">
            <p className="font-medium mb-1">Check: monthly PAYE with these bands</p>
            {SAMPLE_INCOMES.map((inc) => (
              <p key={inc} className="text-gray-600">
                On {formatCurrency(inc)} chargeable income: <strong>{formatCurrency(calculatePAYE(inc, preview.paye_bands))}</strong>
              </p>
            ))}
          </div>

          <div className="flex gap-2">
            <Button onClick={save} disabled={saving}>
              {saving ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Save className="h-4 w-4 mr-2" />}
              Save rates for all schools
            </Button>
            {defaults && (
              <Button variant="outline" onClick={() => setForm(toForm(defaults))}>
                <RotateCcw className="h-4 w-4 mr-2" />Load GRA 2024 defaults
              </Button>
            )}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
