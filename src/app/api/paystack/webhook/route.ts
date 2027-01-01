import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase-server";
import crypto from "crypto";

export const runtime = "nodejs";

/**
 * POST /api/paystack/webhook
 *
 * Paystack calls this after a successful payment.
 * Verifies the signature, then upgrades the school's subscription.
 */
export async function POST(request: NextRequest) {
  const secretKey = process.env.PAYSTACK_SECRET_KEY ?? "";
  if (!secretKey) {
    // Without a key anyone could compute a "valid" signature over "".
    return NextResponse.json({ error: "Payments are not configured" }, { status: 501 });
  }

  const body = await request.text();
  const signature = request.headers.get("x-paystack-signature") ?? "";

  // Verify the request is genuinely from Paystack.
  const expectedSig = crypto
    .createHmac("sha512", secretKey)
    .update(body)
    .digest("hex");

  const sigOk =
    signature.length === expectedSig.length &&
    crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(expectedSig));
  if (!sigOk) {
    console.error("Paystack webhook: invalid signature");
    return NextResponse.json({ error: "Invalid signature" }, { status: 401 });
  }

  try {
    const event = JSON.parse(body);

    if (event.event !== "charge.success") {
      // Acknowledge non-charge events without processing.
      return NextResponse.json({ received: true });
    }

    const { metadata, amount, reference, currency } = event.data;
    const { school_id, plan_id, billing } = metadata ?? {};

    if (!school_id || !plan_id) {
      console.error("Paystack webhook: missing metadata", metadata);
      return NextResponse.json({ received: true });
    }

    const db = getServiceClient();
    // Any database error must reach Paystack as a 500, so that it delivers the
    // event again. Answering 200 would lose a payment the school has made.
    const must = <T extends { error: { message: string } | null }>(step: string, r: T): T => {
      if (r.error) throw new Error(`${step}: ${r.error.message}`);
      return r;
    };

    // Fetch plan to get its code.
    const { data: plan } = must("load plan", await db
      .from("subscription_plans")
      .select("id, code, price_monthly, price_yearly")
      .eq("id", plan_id)
      .maybeSingle());

    if (!plan) {
      console.error("Paystack webhook: plan not found", plan_id);
      return NextResponse.json({ received: true });
    }

    const planObj = plan as { id: string; code: string; price_monthly: number; price_yearly: number };

    // The amount charged must cover the plan price for the chosen billing.
    const expectedPesewas = Math.round(
      Number(billing === "yearly" ? planObj.price_yearly : planObj.price_monthly) * 100
    );
    if ((currency && currency !== "GHS") || Number(amount) < expectedPesewas) {
      console.error("Paystack webhook: amount/currency mismatch", { amount, currency, expectedPesewas, plan_id });
      return NextResponse.json({ received: true });
    }

    // Paystack retries webhooks: process each transaction reference once.
    if (reference) {
      const { data: seen } = must("check invoice", await db
        .from("invoices")
        .select("id")
        .eq("momo_reference", String(reference))
        .limit(1));
      if (seen?.length) return NextResponse.json({ received: true, duplicate: true });
    }

    // Update (or create) the school's subscription.
    const { data: existingSub } = must("load subscription", await db
      .from("school_subscriptions")
      .select("id, plan_id, status, current_period_end")
      .eq("school_id", school_id)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle());

    // Paying for the same plan before it ends adds to the time already paid for.
    const now = new Date();
    const paidUntil = existingSub?.status === "active" && existingSub.plan_id === plan_id && existingSub.current_period_end
      ? new Date(existingSub.current_period_end) : now;
    const periodStart = paidUntil > now ? paidUntil : now;
    const periodEnd = new Date(periodStart);
    if (billing === "yearly") periodEnd.setFullYear(periodEnd.getFullYear() + 1);
    else periodEnd.setMonth(periodEnd.getMonth() + 1);

    const subData = {
      school_id,
      plan_id,
      status: "active",
      current_period_start: now.toISOString(),
      current_period_end: periodEnd.toISOString(),
      trial_ends_at: null,
      auto_renew: true,
      updated_at: now.toISOString(),
    };

    if (existingSub?.id) {
      must("update subscription", await db.from("school_subscriptions").update(subData).eq("id", existingSub.id));
    } else {
      must("create subscription", await db.from("school_subscriptions").insert({ ...subData }));
    }

    // Mirror plan code on schools table for quick reads.
    must("update school", await db.from("schools").update({ subscription_plan: planObj.code }).eq("id", school_id));
    // Paying opens a new school, but not one the platform has closed.
    must("open school", await db.from("schools").update({ status: "active" })
      .eq("id", school_id).or("status.is.null,status.eq.pending_approval"));

    // Record invoice. This comes last: it is what marks the payment as handled,
    // so if anything above fails, the next delivery does it all again.
    const invoiceNum = `INV-${Date.now()}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
    const invoice = await db.from("invoices").insert({
      school_id,
      subscription_id: existingSub?.id ?? null,
      amount: amount / 100, // convert pesewas back to GHS
      currency: "GHS",
      status: "paid",
      period_start: periodStart.toISOString().split("T")[0],
      period_end: periodEnd.toISOString().split("T")[0],
      paid_at: now.toISOString(),
      invoice_number: invoiceNum,
      momo_reference: reference ? String(reference) : null,
    });
    if (invoice.error?.code === "23505") {
      // Delivered twice at once; the other delivery wrote the invoice.
      return NextResponse.json({ received: true, duplicate: true });
    }
    must("record invoice", invoice);

    console.log(`Paystack webhook: school ${school_id} upgraded to ${planObj.code}`);
    return NextResponse.json({ received: true });
  } catch (err) {
    console.error("Paystack webhook error:", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
