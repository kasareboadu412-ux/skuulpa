import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase-server";
import { requireStaff, requireFinance, verifyClassBelongsToSchool } from "@/lib/auth-guard";
import { parseAmount } from "@/lib/money";

export const runtime = "nodejs";

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireStaff();
  if (auth instanceof NextResponse) return auth;
  const { schoolId } = auth;

  try {
    const { id } = await params;
    const supabase = getServiceClient();

    const { data, error } = await supabase
      .from("fee_structures")
      .select("*, class:classes(*)")
      .eq("id", id)
      .eq("school_id", schoolId)
      .single();

    if (error || !data) return NextResponse.json({ error: "Fee structure not found" }, { status: 404 });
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

    const fields: Record<string, unknown> = { ...body };
    for (const k of ["school_id", "id", "created_at"]) delete fields[k];
    if (fields.class_id && !(await verifyClassBelongsToSchool(String(fields.class_id), schoolId))) {
      return NextResponse.json({ error: "Class not found" }, { status: 404 });
    }

    if (fields.amount !== undefined) {
      const amount = parseAmount(fields.amount, { allowZero: true });
      if (amount === null) return NextResponse.json({ error: "Enter a valid amount, zero or more" }, { status: 400 });
      fields.amount = amount;
    }

    const { data, error } = await supabase
      .from("fee_structures")
      .update({ ...fields, updated_at: new Date().toISOString() })
      .eq("id", id)
      .eq("school_id", schoolId)
      .select("*, class:classes(*)")
      .single();

    if (error) return NextResponse.json({ error: "Failed to update fee structure" }, { status: 400 });
    return NextResponse.json({ data });
  } catch {
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function DELETE(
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
      .from("fee_structures")
      .update({ is_active: false, updated_at: new Date().toISOString() })
      .eq("id", id)
      .eq("school_id", schoolId)
      .select("*, class:classes(*)")
      .single();

    if (error) return NextResponse.json({ error: "Fee structure not found" }, { status: 404 });
    return NextResponse.json({ data });
  } catch {
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
