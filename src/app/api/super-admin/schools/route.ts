import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase-server";
import { isStaffLoginOf, requireSuperAdmin } from "@/lib/auth-guard";
import { fetchAll } from "@/lib/fetch-all";
import { planEnd } from "@/lib/subscription";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  const auth = await requireSuperAdmin();
  if (auth instanceof NextResponse) return auth;

  try {
    const supabase = getServiceClient();
    const { searchParams } = new URL(request.url);
    const search = searchParams.get("search") || "";
    const status = searchParams.get("status") || "";
    const plan = searchParams.get("plan") || "";
    const page = parseInt(searchParams.get("page") || "1", 10);
    const pageSize = 20;
    const offset = (page - 1) * pageSize;

    // Inner join only when filtering by plan; otherwise schools without a
    // subscription row would silently disappear from the list.
    let query = supabase
      .from("schools")
      .select(
        plan
          ? "*, school_subscriptions!inner(*, subscription_plans!inner(name, code))"
          : "*, school_subscriptions(*, subscription_plans(name, code))",
        { count: "exact" }
      );

    if (status) query = query.eq("status", status);
    if (search) query = query.or(`name.ilike.%${search}%,email.ilike.%${search}%,phone.ilike.%${search}%`);
    if (plan) query = query.eq("school_subscriptions.subscription_plans.code", plan);

    const { data, error, count } = await query.order("created_at", { ascending: false }).range(offset, offset + pageSize - 1);
    if (error) return NextResponse.json({ error: error.message }, { status: 400 });

    const schoolIds = (data || []).map((s: { id: string }) => s.id);
    const studentCounts: Record<string, number> = {};

    if (schoolIds.length > 0) {
      const { data: counts } = await fetchAll<{ school_id: string }>((from, to) =>
        supabase.from("students").select("school_id").in("school_id", schoolIds).order("id").range(from, to));
      for (const s of counts) studentCounts[s.school_id] = (studentCounts[s.school_id] || 0) + 1;
    }

    const enriched = (data || []).map((school: Record<string, unknown>) => ({
      ...school,
      student_count: studentCounts[school.id as string] || 0,
    }));

    return NextResponse.json({ data: enriched, total: count || 0, page, pageSize, totalPages: Math.ceil((count || 0) / pageSize) });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Internal server error" }, { status: 500 });
  }
}

export async function PATCH(request: NextRequest) {
  const auth = await requireSuperAdmin();
  if (auth instanceof NextResponse) return auth;
  const { userId } = auth;

  try {
    const supabase = getServiceClient();
    const body = await request.json();
    const { id, status, plan_id } = body;
    const extendDays = body.extend_days === undefined ? 0 : Number(body.extend_days);

    if (!id) return NextResponse.json({ error: "School ID is required" }, { status: 400 });
    if (!Number.isInteger(extendDays) || extendDays < 0 || extendDays > 3650) {
      return NextResponse.json({ error: "Days to add must be a whole number up to 3650" }, { status: 400 });
    }

    // ── Plan change, and more days without a payment, on the school's latest subscription ──
    if (plan_id || extendDays) {
      const { data: subRow } = await supabase
        .from("school_subscriptions")
        .select("id, status, trial_ends_at, current_period_end, plan_id")
        .eq("school_id", id)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();

      const subUpdate: Record<string, unknown> = { updated_at: new Date().toISOString() };

      if (plan_id) {
        const { data: plan } = await supabase.from("subscription_plans").select("id").eq("id", plan_id).maybeSingle();
        if (!plan) return NextResponse.json({ error: "Plan not found" }, { status: 404 });
        subUpdate.plan_id = plan_id;
        // Giving a plan to a school whose own has run out starts it again, with
        // no end date until the school pays for one.
        if (planEnd(subRow).expired) {
          Object.assign(subUpdate, { status: "active", trial_ends_at: null, current_period_start: new Date().toISOString(), current_period_end: null });
        }
        // Also mirror the plan code onto the school for quick reads.
        const { data: planCode } = await supabase.from("subscription_plans").select("code").eq("id", plan_id).maybeSingle();
        if (planCode) await supabase.from("schools").update({ subscription_plan: planCode.code }).eq("id", id);
      }

      // Days are added to the plan or trial they have: from its end date, or
      // from today if that has passed.
      if (extendDays) {
        const { endsAt, expired } = planEnd(subRow);
        if (!endsAt) return NextResponse.json({ error: "This school's plan has no end date, so there is nothing to extend" }, { status: 400 });
        const until = new Date((expired ? Date.now() : endsAt.getTime()) + extendDays * 86_400_000).toISOString();
        const trial = subRow?.status === "trial";
        Object.assign(subUpdate, { status: trial ? "trial" : "active", trial_ends_at: trial ? until : null, current_period_end: until });
      }

      if (subRow?.id) {
        const { error: subErr } = await supabase.from("school_subscriptions").update(subUpdate).eq("id", subRow.id);
        if (subErr) return NextResponse.json({ error: subErr.message }, { status: 400 });
      } else if (plan_id) {
        // No subscription yet — create one.
        await supabase.from("school_subscriptions").insert({
          school_id: id,
          plan_id,
          status: "active",
          current_period_start: new Date().toISOString(),
        });
      }
    }

    // ── Status change ──
    if (status) {
      if (!["active", "suspended", "pending_approval", "disabled"].includes(status)) {
        return NextResponse.json({ error: "Invalid status." }, { status: 400 });
      }
      const updateData: Record<string, unknown> = { status, updated_at: new Date().toISOString() };
      if (status === "active") {
        updateData.approved_at = new Date().toISOString();
        updateData.approved_by = userId;
      }
      const { error } = await supabase.from("schools").update(updateData).eq("id", id);
      if (error) return NextResponse.json({ error: error.message }, { status: 400 });
    }

    const { data, error } = await supabase
      .from("schools")
      .select("*, school_subscriptions(*, subscription_plans(name, code))")
      .eq("id", id)
      .single();

    if (error) return NextResponse.json({ error: error.message }, { status: 400 });
    return NextResponse.json({ data });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Internal server error" }, { status: 500 });
  }
}


/**
 * DELETE /api/super-admin/schools  body: { id, confirm_name? }
 * Hard-delete a school, all its data and its staff logins. Irreversible, so a
 * school with payments on record also needs its name typed in.
 */
export async function DELETE(request: NextRequest) {
  const auth = await requireSuperAdmin();
  if (auth instanceof NextResponse) return auth;

  try {
    const { id, confirm_name } = await request.json();
    if (!id) return NextResponse.json({ error: "School ID is required" }, { status: 400 });

    const supabase = getServiceClient();
    const { data: school } = await supabase.from("schools").select("name").eq("id", id).maybeSingle();
    if (!school) return NextResponse.json({ error: "School not found" }, { status: 404 });

    const { count, error: countError } = await supabase
      .from("fee_payments").select("id, student:students!inner(school_id)", { count: "exact", head: true }).eq("student.school_id", id);
    if (countError) return NextResponse.json({ error: "Failed to check the school's payments" }, { status: 400 });
    if (count && String(confirm_name ?? "").trim() !== String(school.name).trim()) {
      return NextResponse.json(
        { error: `This school has ${count} payment${count === 1 ? "" : "s"} on record. Type its name to delete them too, or suspend it instead.`, code: "confirm_name" },
        { status: 409 }
      );
    }

    const { data: staff } = await supabase.from("teachers").select("user_id").eq("school_id", id).not("user_id", "is", null);

    const { error } = await supabase.rpc("delete_school", { p_school: id });
    if (error) return NextResponse.json({ error: error.message }, { status: 400 });

    // Best effort: a login left behind opens nothing without its staff record.
    for (const row of (staff ?? []) as Array<{ user_id: string }>) {
      try {
        const { data: login } = await supabase.auth.admin.getUserById(row.user_id);
        if (login?.user && isStaffLoginOf(login.user, id)) await supabase.auth.admin.deleteUser(row.user_id);
      } catch { /* ignore */ }
    }

    return NextResponse.json({ data: { id, deleted: true } });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Internal server error" }, { status: 500 });
  }
}
