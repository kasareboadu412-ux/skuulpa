import { NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase-server";
import { requireStaff } from "@/lib/auth-guard";
import { planEnd } from "@/lib/subscription";

export const runtime = "nodejs";

/**
 * GET /api/billing/me
 * Returns the current school's subscription + the available plans.
 */
export async function GET() {
  const auth = await requireStaff();
  if (auth instanceof NextResponse) return auth;
  const { schoolId } = auth;

  try {
    const db = getServiceClient();

    const [{ data: sub }, { data: plans }] = await Promise.all([
      db.from("school_subscriptions")
        .select("*, plan:subscription_plans(*)")
        .eq("school_id", schoolId)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle(),
      db.from("subscription_plans")
        .select("*")
        .eq("is_active", true)
        .order("sort_order", { ascending: true }),
    ]);

    const s = sub as {
      status?: string;
      trial_ends_at?: string | null;
      current_period_end?: string | null;
      plan?: { id?: string; name?: string; code?: string } | null;
    } | null;

    const { endsAt, offAt, expired, lapsed } = planEnd(s);
    const daysLeft = endsAt ? Math.ceil((endsAt.getTime() - Date.now()) / 86_400_000) : null;

    return NextResponse.json({
      data: {
        subscription: sub,
        plans: plans ?? [],
        days_left: daysLeft,
        expired,
        lapsed,
        extras_off_at: expired ? offAt?.toISOString() ?? null : null,
        is_trial: s?.status === "trial",
        current_plan_id: s?.plan?.id ?? null,
        current_plan_code: s?.plan?.code ?? null,
      },
    });
  } catch {
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
