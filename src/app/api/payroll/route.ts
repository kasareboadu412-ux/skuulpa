import { NextRequest, NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase-server";
import { requireStaff } from "@/lib/auth-guard";
import { computePayslip, type PayrollConfig } from "@/lib/ghana-payroll";
import { getTaxRates } from "@/lib/tax-rates";

export const runtime = "nodejs";

const SETTINGS_KEY = "payroll_staff";

/**
 * GET /api/payroll
 * Return all staff payroll configs for this school (stored in school.settings).
 */
export async function GET() {
  const auth = await requireStaff();
  if (auth instanceof NextResponse) return auth;
  const { schoolId, role } = auth;
  if (role !== "proprietor" && role !== "admin" && role !== "accountant") {
    return NextResponse.json({ error: "Admin only" }, { status: 403 });
  }

  const db = getServiceClient();
  const { data } = await db.from("schools").select("settings").eq("id", schoolId).maybeSingle();
  const settings = (data?.settings ?? {}) as Record<string, unknown>;
  const configs = (settings[SETTINGS_KEY] ?? []) as PayrollConfig[];
  return NextResponse.json({ data: configs, tax_rates: await getTaxRates() });
}

/**
 * PUT /api/payroll
 * Save all staff payroll configs for this school.
 * Body: { configs: PayrollConfig[] }
 */
export async function PUT(request: NextRequest) {
  const auth = await requireStaff();
  if (auth instanceof NextResponse) return auth;
  const { schoolId, role } = auth;
  if (role !== "proprietor" && role !== "admin" && role !== "accountant") {
    return NextResponse.json({ error: "Admin only" }, { status: 403 });
  }

  const { configs } = await request.json();
  if (!Array.isArray(configs)) return NextResponse.json({ error: "configs must be a list" }, { status: 400 });
  const db = getServiceClient();

  // Everything else in settings is written back below, so it must have loaded.
  const { data: school, error: readError } = await db.from("schools").select("settings").eq("id", schoolId).maybeSingle();
  if (readError || !school) return NextResponse.json({ error: "Couldn't load the school's settings. Please try again." }, { status: 500 });
  const settings = (school?.settings ?? {}) as Record<string, unknown>;
  settings[SETTINGS_KEY] = configs;

  const { error } = await db.from("schools").update({ settings }).eq("id", schoolId);
  if (error) return NextResponse.json({ error: error.message }, { status: 400 });
  return NextResponse.json({ data: configs });
}

/**
 * POST /api/payroll
 * Run payroll for a period. Computes payslips + posts expense entries.
 * Body: { period: "January 2025", month: "2025-01" }
 */
export async function POST(request: NextRequest) {
  const auth = await requireStaff();
  if (auth instanceof NextResponse) return auth;
  const { schoolId, role } = auth;
  if (role !== "proprietor" && role !== "admin" && role !== "accountant") {
    return NextResponse.json({ error: "Admin only" }, { status: 403 });
  }

  const { period, month } = await request.json();
  if (!period || !/^\d{4}-(0[1-9]|1[0-2])$/.test(String(month ?? ""))) {
    return NextResponse.json({ error: "period and month (YYYY-MM) are required" }, { status: 400 });
  }

  const db = getServiceClient();
  const supabase = getServiceClient();

  const { data: school } = await db.from("schools").select("settings").eq("id", schoolId).maybeSingle();
  const settings = (school?.settings ?? {}) as Record<string, unknown>;
  const configs = (settings[SETTINGS_KEY] ?? []) as PayrollConfig[];

  if (configs.length === 0) return NextResponse.json({ error: "No staff payroll profiles configured" }, { status: 400 });

  // Posting the same period twice would double the salary expenses.
  const periodPrefix = `{"_payroll":true,"period":${JSON.stringify(String(period))},`;
  const { data: alreadyPosted } = await db
    .from("expenses")
    .select("id")
    .eq("school_id", schoolId)
    .eq("category", "salary")
    .like("description", `${periodPrefix.replace(/[%\\]/g, (c) => "\\" + c)}%`)
    .limit(1);
  if (alreadyPosted && alreadyPosted.length > 0) {
    return NextResponse.json(
      { error: `Payroll for ${period} has already been posted. Delete its salary, PAYE and SSNIT expenses first to re-run it.` },
      { status: 409 }
    );
  }

  const rates = await getTaxRates();
  const payslips = configs.map((c) => computePayslip(c, period, rates));
  const unpayable = payslips.filter((p) => !Number.isFinite(p.net_pay) || p.net_pay < 0);
  if (unpayable.length > 0) {
    return NextResponse.json(
      { error: `Deductions are more than the pay for ${unpayable.map((p) => p.teacher_name).join(", ")}. Correct their profile first.` },
      { status: 400 }
    );
  }
  const payrollDate = `${month}-25`; // conventional payroll date: 25th of the month

  // Post one expense record per staff member (category: "salary").
  const expenseRows = payslips.map((ps, i) => ({
    school_id: schoolId,
    // Unique per school: a second run of the same month is refused by the
    // database, even when both were started at the same moment.
    payroll_key: `${month}#${i}`,
    category: "salary",
    amount: ps.net_pay,
    description: JSON.stringify({
      _payroll: true,
      period,
      teacher_id: ps.teacher_id,
      teacher_name: ps.teacher_name,
      gross_pay: ps.gross_pay,
      ssnit_employee: ps.ssnit_employee,
      paye: ps.paye,
      custom_deductions_total: ps.custom_deductions_total,
      net_pay: ps.net_pay,
      ssnit_employer: ps.ssnit_employer,
      total_employer_cost: ps.total_employer_cost,
      payslip: ps, // full detail, so the slip can be printed again later
    }),
    date: payrollDate,
  }));

  // Net pay is not all the school spends: the tax and pension it holds back from
  // staff, and its own SSNIT contribution, are paid over as well.
  const toPayOver = Math.round(payslips.reduce((s, p) => s + p.paye + p.ssnit_employee + p.ssnit_employer, 0) * 100) / 100;
  const taxRow = {
    school_id: schoolId,
    payroll_key: `${month}#tax`,
    category: "salary",
    amount: toPayOver,
    description: `PAYE and SSNIT for ${period} (includes the school's own contribution)`,
    date: payrollDate,
  };

  const { error } = await supabase.from("expenses").insert(toPayOver > 0 ? [...expenseRows, taxRow] : expenseRows);
  if (error?.code === "23505") {
    return NextResponse.json(
      { error: `Payroll for ${period} has already been posted. Delete its salary, PAYE and SSNIT expenses first to re-run it.` },
      { status: 409 }
    );
  }
  if (error) return NextResponse.json({ error: "Failed to post payroll: " + error.message }, { status: 400 });

  const totalNet = payslips.reduce((s, p) => s + p.net_pay, 0);
  const totalEmployer = payslips.reduce((s, p) => s + p.total_employer_cost, 0);

  return NextResponse.json({
    data: { payslips, period, total_net: totalNet, total_employer_cost: totalEmployer, tax_and_pension: toPayOver },
  }, { status: 201 });
}
