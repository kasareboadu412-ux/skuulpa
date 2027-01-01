import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase-server";
import { requireFinance } from "@/lib/auth-guard";
import { applyEarlyPaymentDiscount, withdrawEarlyPaymentDiscount } from "@/lib/fee-deadlines";

export const runtime = "nodejs";

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireFinance();
  if (auth instanceof NextResponse) return auth;
  const { schoolId } = auth;

  try {
    const { id } = await params;
    const supabase = getServiceClient();

    const { data, error } = await supabase
      .from("fee_payments")
      .select(
        "*, student:students!inner(id, first_name, last_name, school_id, class:classes(*)), fee_assignment:fee_assignments(*, fee_structure:fee_structures(*)), receipts(*)"
      )
      .eq("id", id)
      .eq("student.school_id", schoolId)
      .single();

    if (error || !data) return NextResponse.json({ error: "Payment not found" }, { status: 404 });
    return NextResponse.json({ data });
  } catch {
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireFinance();
  if (auth instanceof NextResponse) return auth;
  const { schoolId } = auth;

  try {
    const { id } = await params;
    const body = await request.json();
    const supabase = getServiceClient();

    // Verify payment belongs to this school via student
    const { data: existing } = await supabase
      .from("fee_payments")
      .select("id, status, notes, receipt_number, student:students!inner(school_id)")
      .eq("id", id)
      .eq("student.school_id", schoolId)
      .single();

    if (!existing) return NextResponse.json({ error: "Payment not found" }, { status: 404 });

    // Only status/reference/notes may change — never student, amount links, etc.
    const updateData: Record<string, unknown> = {};
    for (const k of ["status", "notes", "transaction_id", "momo_reference", "payment_method"]) {
      if (body[k] !== undefined) updateData[k] = body[k];
    }
    if (updateData.status !== undefined && !["pending", "confirmed", "failed", "refunded"].includes(String(updateData.status))) {
      return NextResponse.json({ error: "Invalid status" }, { status: 400 });
    }
    if (body.status === "confirmed") {
      updateData.verified_at = new Date().toISOString();
    }
    // Money taken off a bill again: keep who did it and why with the payment.
    const reversing = (body.status === "refunded" || body.status === "failed") && existing.status !== body.status;
    if (reversing) {
      const reason = String(body.reason ?? "").trim().slice(0, 300);
      const { data: me } = await supabase.from("teachers").select("first_name, last_name").eq("user_id", auth.userId).maybeSingle();
      const line = `${body.status === "refunded" ? "Refunded" : "Voided"} ${new Date().toISOString().slice(0, 10)} by ${me ? `${me.first_name} ${me.last_name}` : "staff"}${reason ? `: ${reason}` : ""}`;
      updateData.notes = [body.notes ?? existing.notes, line].filter(Boolean).join("\n");
    }

    const { data, error } = await supabase
      .from("fee_payments")
      .update(updateData)
      .eq("id", id)
      .select("*, student:students(*), fee_assignment:fee_assignments(*, fee_structure:fee_structures(*))")
      .single();

    if (error) return NextResponse.json({ error: "Failed to update payment" }, { status: 400 });

    if (body.status === "confirmed") {
      const { data: existingReceipt } = await supabase
        .from("receipts")
        .select("id")
        .eq("payment_id", id)
        .single();

      if (!existingReceipt) {
        await supabase.from("receipts").insert([{
          payment_id: id,
          receipt_number: data.receipt_number ?? `RCP-${Date.now()}`,
          receipt_data: JSON.stringify({
            student_name: `${data.student?.first_name ?? ""} ${data.student?.last_name ?? ""}`,
            amount: data.amount_paid,
            payment_date: data.payment_date,
            receipt_number: data.receipt_number,
            payment_method: data.payment_method,
          }),
          qr_code_data: JSON.stringify({
            type: "payment_receipt",
            receipt: data.receipt_number,
            amount: data.amount_paid,
            date: data.payment_date,
          }),
        }]);
      }
    }

    let earlyDiscount = 0;
    if (body.status === "confirmed" && data?.student_id) {
      try { earlyDiscount = await applyEarlyPaymentDiscount(schoolId, data.student_id, data.payment_date); } catch { /* ignore */ }
    }
    let discountRemoved = 0;
    if (reversing && existing.status === "confirmed") {
      try { discountRemoved = await withdrawEarlyPaymentDiscount(schoolId, data.student_id, data.payment_date); }
      catch { return NextResponse.json({ error: "The payment was reversed, but its early-payment discount could not be checked. Look at this pupil's fees." }, { status: 500 }); }
    }
    return NextResponse.json({ data, early_payment_discount: earlyDiscount, early_discount_removed: discountRemoved });
  } catch {
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
