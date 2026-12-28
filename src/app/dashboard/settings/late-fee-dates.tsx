"use client";

import { useEffect, useState } from "react";
import { Input } from "@/components/ui/input";
import { defaultLateFeeDate } from "@/lib/fee-dates";
import { formatDate } from "@/lib/utils";

interface Term { id: string; name: string; start_date: string; end_date: string; is_current: boolean }
interface Year { id: string; name: string; terms?: Term[] }

/**
 * Per-term "late fees start on" dates for the latest academic year. A term
 * left blank uses the default: one month before it ends.
 */
export function LateFeeDates({
  value,
  onChange,
}: {
  value: Record<string, string>;
  onChange: (next: Record<string, string>) => void;
}) {
  const [year, setYear] = useState<Year | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/academic-years")
      .then((r) => r.json())
      .then((body) => {
        if (cancelled) return;
        const years = (body.data ?? []) as Year[];
        setYear(years.find((y) => y.terms?.some((t) => t.is_current)) ?? years[0] ?? null);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  if (!year?.terms?.length) return null;

  const set = (termId: string, date: string) => {
    const next = { ...value };
    if (date) next[termId] = date;
    else delete next[termId];
    onChange(next);
  };

  return (
    <div className="space-y-2">
      <p className="text-sm font-medium">Late fees start on ({year.name})</p>
      <div className="rounded-md border divide-y">
        {year.terms.map((t) => {
          const fallback = defaultLateFeeDate(t.end_date);
          return (
            <div key={t.id} className="flex flex-wrap items-center gap-3 px-3 py-2 text-sm">
              <span className="w-24 font-medium">{t.name}</span>
              <Input
                type="date"
                aria-label={`Late fees start for ${t.name}`}
                className="w-44"
                min={t.start_date}
                max={t.end_date}
                value={value[t.id] ?? fallback}
                onChange={(e) => set(t.id, e.target.value)}
              />
              <span className="text-xs text-gray-500">
                Term ends {formatDate(t.end_date)}
                {value[t.id] && value[t.id] !== fallback ? (
                  <button type="button" className="ml-2 text-blue-600 hover:underline" onClick={() => set(t.id, "")}>
                    use default
                  </button>
                ) : (
                  " · default: one month before the end"
                )}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
