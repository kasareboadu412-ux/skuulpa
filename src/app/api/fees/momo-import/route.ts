import { NextRequest, NextResponse } from "next/server";
import { requireFinance } from "@/lib/auth-guard";
import { getServiceClient } from "@/lib/supabase-server";
import { applyEarlyPaymentDiscount } from "@/lib/fee-deadlines";
import { normalizePhone } from "@/lib/momo-parse";

interface ImportItem {
  row: number;
  amount: number;
  date: string | null;
  reference?: string;
  sender_name?: string;
  sender_phone?: string;
  transaction_id?: string;
  network?: string;
  allocations: Array<{ student_id: string; amount: number }>;
}

const NETWORKS = ["momomtn", "momovc", "momo_at"];

/** Record the MoMo payments the bursar approved, as confirmed payments with receipts. */
export async function POST(request: NextRequest) {
  const auth = await requireFinance();
  if (auth instanceof NextResponse) return auth;
  const { schoolId } = auth;
  try {
    const body = await request.json();
    const items = (Array.isArray(body?.items) ? body.items : []) as ImportItem[];
    if (!items.length) return NextResponse.json({ error: "Nothing to record" }, { status: 400 });
    if (items.length > 2000) return NextResponse.json({ error: "Record at most 2,000 payments at a time" }, { status: 400 });

    const db = getServiceClient();
    const ids = [...new Set(items.flatMap((i) => (i.allocations ?? []).map((a) => a.student_id)))];
    const ownIds = new Set<string>();
    for (let i = 0; i < ids.length; i += 200) {
      const { data: own, error: ownError } = await db.from("students").select("id").eq("school_id", schoolId).in("id", ids.slice(i, i + 200));
      if (ownError) return NextResponse.json({ error: "Couldn't load the children" }, { status: 500 });
      for (const s of own) ownIds.add(s.id);
    }

    const txIds = [...new Set(items.map((i) => String(i.transaction_id ?? "").trim()).filter(Boolean))];
    const recorded = new Set<string>();
    for (let i = 0; i < txIds.length; i += 200) {
      // Payments typed in by hand keep the MoMo ID in momo_reference.
      for (const column of ["transaction_id", "momo_reference"] as const) {
        const { data: hits, error: hitError } = await db
          .from("fee_payments")
          .select("transaction_id, momo_reference, student:students!inner(school_id)")
          .in(column, txIds.slice(i, i + 200))
          .eq("student.school_id", schoolId)
          .neq("status", "failed");
        // Not knowing what is recorded already, recording more could double it.
        if (hitError) return NextResponse.json({ error: "Couldn't check for payments already recorded" }, { status: 500 });
        for (const h of (hits ?? []) as unknown as Array<Record<typeof column, string>>) recorded.add(h[column]);
      }
    }

    const errors: Array<{ row: number; error: string }> = [];
    const created: Array<{ row: number; student_id: string; amount: number; receipt_number: string }> = [];
    const touched = new Map<string, string>();

    for (const item of items) {
      const amount = Math.round(Number(item.amount) * 100) / 100;
      const allocs = (item.allocations ?? []).map((a) => ({ student_id: a.student_id, amount: Math.round(Number(a.amount) * 100) / 100 }));
      const tx = String(item.transaction_id ?? "").trim();
      if (!(amount > 0)) { errors.push({ row: item.row, error: "Amount must be more than zero" }); continue; }
      if (!allocs.length) { errors.push({ row: item.row, error: "Choose which child this is for" }); continue; }
      if (allocs.some((a) => !ownIds.has(a.student_id) || !(a.amount > 0))) { errors.push({ row: item.row, error: "Unknown child or zero amount" }); continue; }
      const total = Math.round(allocs.reduce((s, a) => s + a.amount, 0) * 100) / 100;
      if (Math.abs(total - amount) > 0.01) { errors.push({ row: item.row, error: `Split adds up to ${total}, not ${amount}` }); continue; }
      if (tx && recorded.has(tx)) { errors.push({ row: item.row, error: `Transaction ${tx} is already recorded` }); continue; }

      const when = item.date && /^\d{4}-\d{2}-\d{2}$/.test(item.date) ? `${item.date}T12:00:00Z` : new Date().toISOString();
      const from = [String(item.sender_name ?? "").trim(), normalizePhone(item.sender_phone)].filter(Boolean).join(" ");
      const notes = `MoMo import${from ? ` from ${from}` : ""}${allocs.length > 1 ? ` (split between ${allocs.length} children)` : ""}`;
      const method = NETWORKS.includes(String(item.network)) ? item.network : "momomtn";

      const receipts = allocs.map(() => `RCP-${Date.now()}-${Math.random().toString(36).substring(2, 8).toUpperCase()}`);
      // One insert for the whole split: every child's share is saved, or none.
      const { error } = await db.from("fee_payments").insert(allocs.map((a, i) => ({
          student_id: a.student_id,
          fee_assignment_id: null,
          amount_paid: a.amount,
          balance_before: 0,
          payment_method: method,
          transaction_id: tx || null,
          momo_reference: String(item.reference ?? "").slice(0, 200) || null,
          receipt_number: receipts[i],
          status: "confirmed",
          payment_date: when,
          verified_at: new Date().toISOString(),
          notes,
      })));
      if (error) { errors.push({ row: item.row, error: "Couldn't save this payment" }); continue; }
      allocs.forEach((a, i) => {
        created.push({ row: item.row, student_id: a.student_id, amount: a.amount, receipt_number: receipts[i] });
        const prev = touched.get(a.student_id);
        if (!prev || when > prev) touched.set(a.student_id, when);
      });
      if (tx) recorded.add(tx);
    }

    let discounts = 0;
    for (const [studentId, when] of touched) {
      try { discounts += (await applyEarlyPaymentDiscount(schoolId, studentId, when)) > 0 ? 1 : 0; } catch { /* ignore */ }
    }

    return NextResponse.json({ data: { recorded: new Set(created.map((c) => c.row)).size, payments: created, errors, early_discounts: discounts } });
  } catch {
    return NextResponse.json({ error: "Couldn't record the payments" }, { status: 500 });
  }
}
