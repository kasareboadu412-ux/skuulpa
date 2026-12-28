/**
 * Ghana Payroll Engine. Rates are set by the platform admin (see TaxRates);
 * the defaults are GRA's 2024 rates.
 *
 * Sources:
 * - GRA PAYE: https://gra.gov.gh/domestic-tax/tax-types/paye/
 * - SSNIT: https://www.ssnit.org.gh (18.5% total — 5.5% employee, 13% employer)
 * - PwC Tax Summaries: https://taxsummaries.pwc.com/ghana/individual/taxes-on-personal-income
 */

// ── Tax rates ─────────────────────────────────────────────────────
// The platform admin keeps these current in Super Admin → Settings →
// Payroll tax (stored in platform_settings). DEFAULT_TAX_RATES is the
// fallback used until then, and the starting point of that screen.

export interface PayeBand {
  /** Width of this slice of monthly chargeable income in GH₵; null = everything above. */
  width: number | null;
  /** Tax rate for the slice, as a fraction (0.175 = 17.5%). */
  rate: number;
}

export interface TaxRates {
  ssnit_employee_rate: number; // fraction of basic salary
  ssnit_employer_rate: number; // fraction of basic salary
  paye_bands: PayeBand[];      // in order; the last band has width null
  effective_from: string;      // YYYY-MM-DD, as published by GRA
  source: string;              // e.g. "GRA 2024 monthly PAYE table"
  updated_at?: string | null;
  updated_by?: string | null;
}

/** GRA 2024 monthly PAYE bands; SSNIT 5.5% employee / 13% employer. */
export const DEFAULT_TAX_RATES: TaxRates = {
  ssnit_employee_rate: 0.055,
  ssnit_employer_rate: 0.13,
  paye_bands: [
    { width: 490, rate: 0 },
    { width: 110, rate: 0.05 },
    { width: 130, rate: 0.1 },
    { width: 3166.67, rate: 0.175 },
    { width: 16000, rate: 0.25 },
    { width: 30520, rate: 0.3 },
    { width: null, rate: 0.35 },
  ],
  effective_from: "2024-01-01",
  source: "GRA 2024 monthly PAYE table",
  updated_at: null,
  updated_by: null,
};

/** Check rates sent from the admin screen. Returns an error message or null. */
export function validateTaxRates(r: unknown): string | null {
  const t = r as Partial<TaxRates> | null;
  if (!t || typeof t !== "object") return "Rates are missing";
  const frac = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v >= 0 && v < 1;
  if (!frac(t.ssnit_employee_rate) || !frac(t.ssnit_employer_rate)) return "SSNIT rates must be between 0% and 100%";
  const bands = t.paye_bands;
  if (!Array.isArray(bands) || bands.length < 2 || bands.length > 15) return "Give between 2 and 15 PAYE bands";
  for (let i = 0; i < bands.length; i++) {
    const b = bands[i];
    const last = i === bands.length - 1;
    if (!b || !frac(b.rate)) return `Band ${i + 1}: rate must be between 0% and 100%`;
    if (last ? b.width !== null : !(typeof b.width === "number" && Number.isFinite(b.width) && b.width > 0)) {
      return last ? "The last band must cover everything above" : `Band ${i + 1}: amount must be more than 0`;
    }
  }
  if (typeof t.effective_from !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(t.effective_from)) return "Give the date the rates take effect";
  return null;
}

/** Calculate monthly PAYE on chargeable income using graduated bands. */
export function calculatePAYE(chargeableIncome: number, bands: PayeBand[] = DEFAULT_TAX_RATES.paye_bands): number {
  let tax = 0;
  let remaining = chargeableIncome;
  for (const band of bands) {
    if (remaining <= 0) break;
    const taxable = band.width === null ? remaining : Math.min(remaining, band.width);
    tax += taxable * band.rate;
    remaining -= taxable;
  }
  return Math.round(tax * 100) / 100;
}

const pct = (f: number) => `${Math.round(f * 1000) / 10}%`;

export interface CustomDeduction {
  id: string;          // uuid from the UI
  label: string;       // e.g. "Staff loan", "Cooperative", "Union dues"
  type: "fixed" | "percent";
  value: number;       // amount or percentage
}

export interface PayrollConfig {
  teacher_id: string;
  teacher_name: string;
  basic_salary: number;
  transport_allowance: number;
  housing_allowance: number;
  medical_allowance: number;
  responsibility_allowance: number;
  other_allowance: number;
  custom_deductions: CustomDeduction[];
  // computed flags
  ssnit_exempt?: boolean;  // e.g. if the teacher is not a citizen
}

export interface PayslipLine {
  label: string;
  amount: number;
  type: "earning" | "deduction" | "employer_cost" | "info";
}

export interface Payslip {
  teacher_id: string;
  teacher_name: string;
  period: string;       // e.g. "January 2025"
  basic_salary: number;
  total_allowances: number;
  gross_pay: number;
  ssnit_employee: number;
  chargeable_income: number;
  paye: number;
  custom_deductions_total: number;
  total_deductions: number;
  net_pay: number;
  ssnit_employer: number;  // school's cost (not deducted from employee)
  ssnit_employee_rate: number;
  ssnit_employer_rate: number;
  total_employer_cost: number;
  lines: PayslipLine[];
  custom_deductions: Array<{ label: string; amount: number }>;
}

export function computePayslip(config: PayrollConfig, period: string, rates: TaxRates = DEFAULT_TAX_RATES): Payslip {
  const {
    basic_salary, transport_allowance, housing_allowance,
    medical_allowance, responsibility_allowance, other_allowance,
  } = config;

  const total_allowances =
    transport_allowance + housing_allowance +
    medical_allowance + responsibility_allowance + other_allowance;

  const gross_pay = basic_salary + total_allowances;

  const ssnit_employee = config.ssnit_exempt
    ? 0
    : Math.round(basic_salary * rates.ssnit_employee_rate * 100) / 100;

  const chargeable_income = Math.max(0, gross_pay - ssnit_employee);
  const paye = calculatePAYE(chargeable_income, rates.paye_bands);

  const resolved_custom: Array<{ label: string; amount: number }> = (config.custom_deductions ?? []).map((d) => ({
    label: d.label,
    amount: d.type === "fixed"
      ? d.value
      : Math.round(gross_pay * (d.value / 100) * 100) / 100,
  }));
  const custom_deductions_total = resolved_custom.reduce((s, d) => s + d.amount, 0);

  const total_deductions = ssnit_employee + paye + custom_deductions_total;
  const net_pay = Math.round((gross_pay - total_deductions) * 100) / 100;

  const ssnit_employer = config.ssnit_exempt
    ? 0
    : Math.round(basic_salary * rates.ssnit_employer_rate * 100) / 100;
  const total_employer_cost = Math.round((gross_pay + ssnit_employer) * 100) / 100;

  const lines: PayslipLine[] = [
    { label: "Basic Salary", amount: basic_salary, type: "earning" },
    ...(transport_allowance > 0 ? [{ label: "Transport Allowance", amount: transport_allowance, type: "earning" as const }] : []),
    ...(housing_allowance > 0 ? [{ label: "Housing Allowance", amount: housing_allowance, type: "earning" as const }] : []),
    ...(medical_allowance > 0 ? [{ label: "Medical Allowance", amount: medical_allowance, type: "earning" as const }] : []),
    ...(responsibility_allowance > 0 ? [{ label: "Responsibility Allowance", amount: responsibility_allowance, type: "earning" as const }] : []),
    ...(other_allowance > 0 ? [{ label: "Other Allowance", amount: other_allowance, type: "earning" as const }] : []),
    { label: "Gross Pay", amount: gross_pay, type: "info" },
    { label: `SSNIT (${pct(rates.ssnit_employee_rate)} of basic)`, amount: ssnit_employee, type: "deduction" },
    { label: `PAYE (income tax on GHS ${chargeable_income.toFixed(2)})`, amount: paye, type: "deduction" },
    ...resolved_custom.map((d) => ({ label: d.label, amount: d.amount, type: "deduction" as const })),
    { label: "Net Pay", amount: net_pay, type: "info" },
    { label: `SSNIT Employer (${pct(rates.ssnit_employer_rate)} — school bears)`, amount: ssnit_employer, type: "employer_cost" },
    { label: "Total Employer Cost", amount: total_employer_cost, type: "employer_cost" },
  ];

  return {
    teacher_id: config.teacher_id,
    teacher_name: config.teacher_name,
    period,
    basic_salary,
    total_allowances,
    gross_pay,
    ssnit_employee,
    chargeable_income,
    paye,
    custom_deductions_total,
    total_deductions,
    net_pay,
    ssnit_employer,
    ssnit_employee_rate: rates.ssnit_employee_rate,
    ssnit_employer_rate: rates.ssnit_employer_rate,
    total_employer_cost,
    lines,
    custom_deductions: resolved_custom,
  };
}
