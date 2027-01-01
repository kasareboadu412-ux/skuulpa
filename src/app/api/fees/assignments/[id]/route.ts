import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase-server";
import { requireFinance } from "@/lib/auth-guard";
import { EARLY_DISCOUNT_NAME, isOneOffFee } from "@/lib/fee-deadlines";

export const runtime = "nodejs";

/**
 * DELETE /api/fees/assignments/[id]
 * Take a wrongly assigned fee off one pupil's bill. Refused while money is
 * recorded against it: refund or void that payment first.
 */
export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireFinance();
  if (auth instanceof NextResponse) return auth;
  const { schoolId } = auth;

  try {
    const { id } = await params;
    const db = getServiceClient();

    const { data } = await db
      .from("fee_assignments")
      .select("id, student_id, term_id, amount_after_discount, student:students!inner(school_id), fee_structure:fee_structures(name, category), fee_payments(status)")
      .eq("id", id)
      .eq("student.school_id", schoolId)
      .maybeSingle();
    const line = data as unknown as {
      student_id: string; term_id: string | null; amount_after_discount: number | null;
      fee_structure: { name: string; category: string } | null; fee_payments: Array<{ status: string }>;
    } | null;
    if (!line) return NextResponse.json({ error: "Fee not found" }, { status: 404 });
    if (line.fee_payments.some((p) => p.status === "confirmed" || p.status === "pending")) {
      return NextResponse.json({ error: "A payment is recorded against this fee. Refund or void it first." }, { status: 409 });
    }

    // Refunded and voided payments stay in the ledger, no longer tied to this fee.
    const { error: detachError } = await db
      .from("fee_payments").update({ fee_assignment_id: null }).eq("fee_assignment_id", id).in("status", ["refunded", "failed"]);
    if (detachError) return NextResponse.json({ error: "Failed to remove the fee" }, { status: 400 });
    // A payment recorded against it in the meantime makes the database refuse this.
    const { error } = await db.from("fee_assignments").delete().eq("id", id);
    if (error) return NextResponse.json({ error: "Failed to remove the fee" }, { status: 400 });

    // The early-payment discount is a share of the term's tuition: shrink it to match.
    if (line.term_id && line.fee_structure?.category === "tuition" && !isOneOffFee(line.fee_structure.name)) {
      const { data: rest, error: restError } = await db
        .from("fee_assignments")
        .select("id, amount_after_discount, fee_structure:fee_structures!inner(name, category)")
        .eq("student_id", line.student_id)
        .eq("term_id", line.term_id)
        .eq("fee_structure.category", "tuition");
      if (restError) return NextResponse.json({ error: "The fee was removed, but its early-payment discount could not be updated" }, { status: 500 });
      const lines = rest as unknown as Array<{ id: string; amount_after_discount: number | null; fee_structure: { name: string } }>;
      const discount = lines.find((l) => l.fee_structure.name === EARLY_DISCOUNT_NAME);
      if (discount) {
        const left = lines.filter((l) => !isOneOffFee(l.fee_structure.name)).reduce((s, l) => s + Number(l.amount_after_discount ?? 0), 0);
        const before = left + Number(line.amount_after_discount ?? 0);
        const amount = before > 0 ? Math.round((Number(discount.amount_after_discount ?? 0) * left / before) * 100) / 100 : 0;
        const { error: discountError } = amount === 0
          ? await db.from("fee_assignments").delete().eq("id", discount.id)
          : await db.from("fee_assignments").update({ amount_after_discount: amount }).eq("id", discount.id);
        if (discountError) return NextResponse.json({ error: "The fee was removed, but its early-payment discount could not be updated" }, { status: 500 });
      }
    }
    return NextResponse.json({ data: { id, deleted: true } });
  } catch {
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
