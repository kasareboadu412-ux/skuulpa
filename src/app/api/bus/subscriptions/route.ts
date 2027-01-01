import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase-server";
import { fetchAll } from "@/lib/fetch-all";
import { requireStaffModule, forbidUnlessAdmin } from "@/lib/auth-guard";
import {
  assignServiceFee,
  perPeriodAmount,
  BILLING_FREQUENCIES,
  type BillingFrequency,
} from "@/lib/service-fees";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  const auth = await requireStaffModule("bus");
  if (auth instanceof NextResponse) return auth;
  const { schoolId } = auth;

  try {
    const supabase = getServiceClient();
    const { searchParams } = new URL(request.url);
    const student_id = searchParams.get("student_id");
    const route_id = searchParams.get("route_id");

    let query = supabase
      .from("bus_subscriptions")
      .select("*, student:students!inner(id, first_name, last_name, school_id), bus_route:bus_routes!inner(id, name, school_id), stop:bus_stops(*)")
      .eq("student.school_id", schoolId)
      .order("created_at", { ascending: false })
      .order("id");

    if (student_id) query = query.eq("student_id", student_id);
    if (route_id) query = query.eq("bus_route_id", route_id);

    const { data, error } = await fetchAll((from, to) => query.range(from, to));
    if (error) return NextResponse.json({ error: "Failed to fetch bus subscriptions" }, { status: 400 });
    return NextResponse.json({ data });
  } catch {
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const auth = await requireStaffModule("bus");
  if (auth instanceof NextResponse) return auth;
  const notAdmin = forbidUnlessAdmin(auth);
  if (notAdmin) return notAdmin;
  const { schoolId } = auth;

  try {
    const supabase = getServiceClient();
    const body = await request.json();
    const { student_id, bus_route_id, stop_id, trip_type, start_date, end_date } = body;
    const billing_frequency: BillingFrequency = BILLING_FREQUENCIES.includes(body.billing_frequency)
      ? body.billing_frequency
      : "termly";

    if (!student_id || !bus_route_id || !start_date) {
      return NextResponse.json({ error: "student_id, bus_route_id, and start_date are required" }, { status: 400 });
    }
    if ([start_date, end_date].some((d) => d && !/^\d{4}-\d{2}-\d{2}$/.test(d))) {
      return NextResponse.json({ error: "Invalid date" }, { status: 400 });
    }

    // Verify student belongs to this school
    const { data: student } = await supabase
      .from("students")
      .select("id, first_name, last_name")
      .eq("id", student_id)
      .eq("school_id", schoolId)
      .maybeSingle();

    if (!student) return NextResponse.json({ error: "Student not found" }, { status: 404 });

    // Verify bus route belongs to this school
    const { data: route } = await supabase
      .from("bus_routes")
      .select("id, name, zones")
      .eq("id", bus_route_id)
      .eq("school_id", schoolId)
      .maybeSingle();

    if (!route) return NextResponse.json({ error: "Bus route not found" }, { status: 404 });

    if (stop_id) {
      const { data: own } = await supabase.from("bus_stops").select("id").eq("id", stop_id).eq("bus_route_id", bus_route_id).maybeSingle();
      if (!own) return NextResponse.json({ error: "That stop isn't on this route" }, { status: 400 });
    }
    if (end_date && end_date < start_date) {
      return NextResponse.json({ error: "The end date is before the start date" }, { status: 400 });
    }

    // One bus per child at a time, or two one-way trips on different routes.
    const trip = trip_type ?? "round_trip";
    let overlapQuery = supabase
      .from("bus_subscriptions").select("bus_route_id, trip_type, bus_route:bus_routes(name)")
      .eq("student_id", student_id).eq("is_active", true).or(`end_date.is.null,end_date.gte.${start_date}`);
    if (end_date) overlapQuery = overlapQuery.lte("start_date", end_date);
    const { data: current, error: overlapError } = await overlapQuery;
    if (overlapError) return NextResponse.json({ error: "Failed to check the child's bus" }, { status: 400 });
    const rides = current as unknown as Array<{ bus_route_id: string; trip_type: string; bus_route: { name: string } | null }>;
    const clash = rides.find((r) => r.bus_route_id === bus_route_id || r.trip_type !== "one_way" || trip !== "one_way") ?? rides[1];
    if (clash) {
      return NextResponse.json(
        { error: `${student.first_name} is already on the bus (${clash.bus_route?.name ?? "another route"}) for these dates. Remove that first.` },
        { status: 409 }
      );
    }

    // Price comes from the zone the family lives in. Routes with several zones
    // must name one; before, every child silently paid the first zone's fee.
    const zones = ((route.zones ?? []) as Array<{ zone_name: string; fee: number }>).filter((z) => z && z.zone_name);
    let zone: { zone_name: string; fee: number } | undefined;
    if (typeof body.zone_name === "string" && body.zone_name) {
      zone = zones.find((z) => z.zone_name === body.zone_name);
      if (!zone) return NextResponse.json({ error: "That zone isn't on this route" }, { status: 400 });
    } else if (stop_id) {
      const { data: stop } = await supabase.from("bus_stops").select("name").eq("id", stop_id).eq("bus_route_id", bus_route_id).maybeSingle();
      zone = stop ? zones.find((z) => z.zone_name === (stop as { name: string }).name) : undefined;
    }
    if (!zone && zones.length === 1) zone = zones[0];
    if (!zone && zones.length > 1) {
      return NextResponse.json({ error: "Pick the zone the child is picked up from" }, { status: 400 });
    }
    let feeAmount = Number(zone?.fee ?? 0);

    if (trip_type === "one_way") feeAmount = Math.round(feeAmount * 0.6 * 100) / 100;

    if (end_date && start_date) {
      const days = Math.round((new Date(end_date).getTime() - new Date(start_date).getTime()) / (1000 * 60 * 60 * 24));
      const fullTermDays = 90;
      if (days < fullTermDays) feeAmount = Math.round((feeAmount / fullTermDays) * days * 100) / 100;
    }

    const { data, error } = await supabase
      .from("bus_subscriptions")
      .insert([{
        student_id,
        bus_route_id,
        stop_id: stop_id ?? null,
        trip_type: trip,
        fee_amount: feeAmount,
        start_date,
        end_date: end_date ?? null,
        is_active: true,
      }])
      .select("*, student:students(*), bus_route:bus_routes(*), stop:bus_stops(*)")
      .single();

    // 23P01: the same one exists. 40P01: the same one was being saved at this moment.
    if (error?.code === "23P01" || error?.code === "40P01") return NextResponse.json({ error: `${student.first_name} is already on this bus for these dates.` }, { status: 409 });
    if (error) return NextResponse.json({ error: "Failed to create bus subscription" }, { status: 400 });

    // Record the bus fee on the student's ledger so it is payable like any fee.
    const label = `Bus: ${route.name}${zone && zones.length > 1 ? ` – ${zone.zone_name}` : ""} (${billing_frequency})`;
    const feeResult = await assignServiceFee({
      schoolId,
      studentId: student_id,
      category: "bus",
      label,
      termTotal: feeAmount,
      frequency: billing_frequency,
    });

    return NextResponse.json(
      {
        data,
        fee: feeResult
          ? {
              assigned: true,
              term_total: feeAmount,
              billing_frequency,
              per_period: perPeriodAmount(feeAmount, billing_frequency),
            }
          : { assigned: false, reason: "No current term set — set a current term to bill this subscription." },
      },
      { status: 201 }
    );
  } catch {
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
