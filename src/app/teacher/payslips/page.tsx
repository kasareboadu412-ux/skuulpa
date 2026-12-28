"use client";

import { useEffect, useState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Printer, Wallet } from "lucide-react";
import { toast } from "sonner";
import { formatCurrency, formatDate } from "@/lib/utils";
import { printPayslips, type StoredPayslip } from "@/lib/payslip-print";

type Slip = StoredPayslip & { paid_on: string };

export default function MyPayslipsPage() {
  const [slips, setSlips] = useState<Slip[] | null>(null);
  const [schoolName, setSchoolName] = useState("School");

  useEffect(() => {
    let cancelled = false;
    fetch("/api/teachers/me/payslips")
      .then(async (res) => {
        const body = await res.json();
        if (cancelled) return;
        if (!res.ok) {
          toast.error(body.error || "Couldn't load payslips");
          setSlips([]);
          return;
        }
        setSlips(body.data ?? []);
        if (body.school_name) setSchoolName(body.school_name);
      })
      .catch(() => !cancelled && setSlips([]));
    return () => {
      cancelled = true;
    };
  }, []);

  const print = (s: Slip) => {
    if (!printPayslips([s], schoolName)) toast.error("Allow pop-ups to print your payslip");
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-gray-900">My Payslips</h1>
        <p className="text-sm text-gray-500 mt-1">Your monthly payslips, once the school has run payroll.</p>
      </div>
      <Card>
        <CardHeader>
          <CardTitle>Payslips</CardTitle>
          <CardDescription>Print or save any month as PDF from the print window.</CardDescription>
        </CardHeader>
        <CardContent>
          {slips === null ? (
            <div className="h-32 bg-gray-100 rounded animate-pulse" />
          ) : slips.length === 0 ? (
            <div className="text-center py-10 text-sm text-gray-500">
              <Wallet className="h-8 w-8 mx-auto mb-2 text-gray-300" />
              No payslips yet.
            </div>
          ) : (
            <ul className="divide-y">
              {slips.map((s, i) => (
                <li key={i} className="flex flex-wrap items-center gap-3 py-3">
                  <div className="flex-1 min-w-0">
                    <p className="font-medium text-gray-900">{s.period}</p>
                    <p className="text-xs text-gray-500">
                      Gross {formatCurrency(s.gross_pay)} · Deductions {formatCurrency(s.total_deductions)} · Paid {formatDate(s.paid_on)}
                    </p>
                  </div>
                  <span className="font-bold text-green-700">{formatCurrency(s.net_pay)}</span>
                  <Button variant="outline" size="sm" onClick={() => print(s)}>
                    <Printer className="h-3.5 w-3.5 mr-1" /> Print
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
