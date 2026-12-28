import { NextRequest, NextResponse } from "next/server";
import { requireSuperAdmin } from "@/lib/auth-guard";
import { getCurrentUser } from "@/lib/supabase-server";
import { DEFAULT_TAX_RATES, validateTaxRates, type TaxRates } from "@/lib/ghana-payroll";
import { getTaxRates, saveTaxRates } from "@/lib/tax-rates";

export const runtime = "nodejs";

/** GET /api/super-admin/tax-rates — rates in force, plus the built-in defaults. */
export async function GET() {
  const auth = await requireSuperAdmin();
  if (auth instanceof NextResponse) return auth;
  return NextResponse.json({ data: await getTaxRates(), defaults: DEFAULT_TAX_RATES });
}

/** PUT /api/super-admin/tax-rates — replace the rates for every school. */
export async function PUT(request: NextRequest) {
  const auth = await requireSuperAdmin();
  if (auth instanceof NextResponse) return auth;
  let body: TaxRates;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const problem = validateTaxRates(body);
  if (problem) return NextResponse.json({ error: problem }, { status: 400 });
  const user = await getCurrentUser();
  const err = await saveTaxRates(body, user?.email ?? null);
  if (err) return NextResponse.json({ error: "Failed to save rates" }, { status: 500 });
  return NextResponse.json({ data: await getTaxRates() });
}
