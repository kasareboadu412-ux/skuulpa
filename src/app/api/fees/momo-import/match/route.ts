import { NextRequest, NextResponse } from "next/server";
import { requireSchoolAdmin } from "@/lib/auth-guard";
import { getServiceClient } from "@/lib/supabase-server";
import { matchMomoRows } from "@/lib/momo-match";
import type { MomoRow } from "@/lib/momo-parse";

/** Suggest which child each imported MoMo payment is for. Nothing is saved. */
export async function POST(request: NextRequest) {
  const auth = await requireSchoolAdmin();
  if (auth instanceof NextResponse) return auth;
  try {
    const body = await request.json();
    const rows = (Array.isArray(body?.rows) ? body.rows : []) as MomoRow[];
    if (!rows.length) return NextResponse.json({ error: "No payments to match" }, { status: 400 });
    if (rows.length > 2000) return NextResponse.json({ error: "Import at most 2,000 payments at a time" }, { status: 400 });
    const matches = await matchMomoRows(getServiceClient(), auth.schoolId, rows);
    return NextResponse.json({ data: matches });
  } catch {
    return NextResponse.json({ error: "Couldn't match the payments" }, { status: 500 });
  }
}
