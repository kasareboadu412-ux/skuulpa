import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase-server";
import { fetchAll } from "@/lib/fetch-all";
import { requireStaffModule, forbidUnlessAdmin } from "@/lib/auth-guard";
import {
  assignServiceFee,
  perPeriodAmount,
  BILLING_FREQUENCIES,
  TERM_WEEKS,
  type BillingFrequency,
} from "@/lib/service-fees";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  const auth = await requireStaffModule("feeding");
  if (auth instanceof NextResponse) return auth;
  const { schoolId } = auth;

  try {
    const supabase = getServiceClient();
    const { searchParams } = new URL(request.url);
    const student_id = searchParams.get("student_id");

    let query = supabase
      .from("feeding_subscriptions")
      .select("*, student:students!inner(id, first_name, last_name, school_id), feeding_plan:feeding_plans(*)")
      .eq("student.school_id", schoolId)
      .order("created_at", { ascending: false })
      .order("id");

    if (student_id) query = query.eq("student_id", student_id);

    const { data, error } = await fetchAll((from, to) => query.range(from, to));
    if (error) return NextResponse.json({ error: "Failed to fetch feeding subscriptions" }, { status: 400 });
    return NextResponse.json({ data });
  } catch {
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const auth = await requireStaffModule("feeding");
  if (auth instanceof NextResponse) return auth;
  const notAdmin = forbidUnlessAdmin(auth);
  if (notAdmin) return notAdmin;
  const { schoolId } = auth;

  try {
    const supabase = getServiceClient();
    const body = await request.json();
    const { student_id, feeding_plan_id, days_per_week, start_date, end_date } = body;
    const daysPerWeek = Number(days_per_week) > 0 ? Number(days_per_week) : 5;
    const billing_frequency: BillingFrequency = BILLING_FREQUENCIES.includes(body.billing_frequency)
      ? body.billing_frequency
      : "termly";

    if (!student_id || !feeding_plan_id || !start_date) {
      return NextResponse.json({ error: "student_id, feeding_plan_id, and start_date are required" }, { status: 400 });
    }

    // Verify student belongs to this school
    const { data: student } = await supabase
      .from("students")
      .select("id")
      .eq("id", student_id)
      .eq("school_id", schoolId)
      .maybeSingle();

    if (!student) return NextResponse.json({ error: "Student not found" }, { status: 404 });

    // Verify feeding plan belongs to this school
    const { data: plan } = await supabase
      .from("feeding_plans")
      .select("id, name, daily_rate")
      .eq("id", feeding_plan_id)
      .eq("school_id", schoolId)
      .maybeSingle();

    if (!plan) return NextResponse.json({ error: "Feeding plan not found" }, { status: 404 });
    if ([start_date, end_date].some((d) => d && !/^\d{4}-\d{2}-\d{2}$/.test(d)) || (end_date && end_date < start_date)) {
      return NextResponse.json({ error: "Check the start and end dates" }, { status: 400 });
    }

    // A child can have breakfast and lunch plans, but not the same plan twice:
    // with different days each would be billed.
    const already = `This child is already on ${plan.name} for these dates. Remove that first.`;
    let overlapQuery = supabase
      .from("feeding_subscriptions").select("id")
      .eq("student_id", student_id).eq("feeding_plan_id", feeding_plan_id).eq("is_active", true)
      .or(`end_date.is.null,end_date.gte.${start_date}`);
    if (end_date) overlapQuery = overlapQuery.lte("start_date", end_date);
    const { data: current, error: overlapError } = await overlapQuery.limit(1);
    if (overlapError) return NextResponse.json({ error: "Failed to check the child's meals" }, { status: 400 });
    if (current.length) return NextResponse.json({ error: already }, { status: 409 });

    const { data, error } = await supabase
      .from("feeding_subscriptions")
      .insert([{ student_id, feeding_plan_id, days_per_week: daysPerWeek, start_date, end_date: end_date ?? null, is_active: true }])
      .select("*, student:students(*), feeding_plan:feeding_plans(*)")
      .single();

    // 23P01: the same one exists. 40P01: the same one was being saved at this moment.
    if (error?.code === "23P01" || error?.code === "40P01") return NextResponse.json({ error: already }, { status: 409 });
    if (error) return NextResponse.json({ error: "Failed to create feeding subscription" }, { status: 400 });

    // Term total = daily rate × days per week × weeks in term.
    const termTotal = Math.round(Number(plan.daily_rate) * daysPerWeek * TERM_WEEKS * 100) / 100;
    const label = `Feeding: ${plan.name} (${daysPerWeek}d/wk, ${billing_frequency})`;
    const feeResult = await assignServiceFee({
      schoolId,
      studentId: student_id,
      category: "feeding",
      label,
      termTotal,
      frequency: billing_frequency,
    });

    return NextResponse.json(
      {
        data,
        fee: feeResult
          ? {
              assigned: true,
              term_total: termTotal,
              billing_frequency,
              per_period: perPeriodAmount(termTotal, billing_frequency),
            }
          : { assigned: false, reason: "No current term set — set a current term to bill this subscription." },
      },
      { status: 201 }
    );
  } catch {
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
