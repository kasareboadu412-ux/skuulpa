import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase-server";
import { requireStaff, requireFinance, verifyClassBelongsToSchool } from "@/lib/auth-guard";
import { EARLY_DISCOUNT_NAME, LATE_FEE_NAME } from "@/lib/fee-deadlines";
import { parseAmount } from "@/lib/money";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  const auth = await requireStaff();
  if (auth instanceof NextResponse) return auth;
  const { schoolId } = auth;

  try {
    const supabase = getServiceClient();
    const { searchParams } = new URL(request.url);
    const class_id = searchParams.get("class_id");
    const category = searchParams.get("category");

    let query = supabase
      .from("fee_structures")
      .select("*, class:classes(*)")
      .eq("school_id", schoolId)
      .order("created_at", { ascending: false });

    if (class_id) query = query.eq("class_id", class_id);
    if (category) query = query.eq("category", category);

    const { data, error } = await query;
    if (error) return NextResponse.json({ error: "Failed to fetch fee structures" }, { status: 400 });
    // Hide the internal holders of early-payment discounts and late fees.
    const visible = (data ?? []).filter(
      (f: { name: string }) => f.name !== EARLY_DISCOUNT_NAME && f.name !== LATE_FEE_NAME
    );
    return NextResponse.json({ data: visible });
  } catch {
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  const auth = await requireFinance();
  if (auth instanceof NextResponse) return auth;
  const { schoolId } = auth;

  try {
    const supabase = getServiceClient();
    const body = await request.json();

    const fields: Record<string, unknown> = { ...body };
    for (const k of ["school_id", "id", "created_at", "updated_at"]) delete fields[k];
    if (fields.class_id && !(await verifyClassBelongsToSchool(String(fields.class_id), schoolId))) {
      return NextResponse.json({ error: "Class not found" }, { status: 404 });
    }

    const amount = parseAmount(fields.amount, { allowZero: true });
    if (amount === null) return NextResponse.json({ error: "Enter a valid amount, zero or more" }, { status: 400 });
    fields.amount = amount;

    const { data, error } = await supabase
      .from("fee_structures")
      .insert([{ ...fields, school_id: schoolId }])
      .select("*, class:classes(*)")
      .single();

    if (error) return NextResponse.json({ error: "Failed to create fee structure" }, { status: 400 });
    return NextResponse.json({ data }, { status: 201 });
  } catch {
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
