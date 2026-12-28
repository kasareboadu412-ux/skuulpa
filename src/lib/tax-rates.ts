import { getServiceClient } from "./supabase-server";
import { DEFAULT_TAX_RATES, type TaxRates } from "./ghana-payroll";

const KEY = "gh_payroll_rates";

/** The payroll tax rates in force: the platform admin's, else the built-in defaults. */
export async function getTaxRates(): Promise<TaxRates> {
  const { data, error } = await getServiceClient()
    .from("platform_settings")
    .select("value, updated_at, updated_by")
    .eq("key", KEY)
    .maybeSingle();
  if (error || !data) return DEFAULT_TAX_RATES;
  const row = data as { value: TaxRates; updated_at: string; updated_by: string | null };
  return { ...DEFAULT_TAX_RATES, ...row.value, updated_at: row.updated_at, updated_by: row.updated_by };
}

export async function saveTaxRates(rates: TaxRates, by: string | null): Promise<string | null> {
  const db = getServiceClient();
  const value = {
    ssnit_employee_rate: rates.ssnit_employee_rate,
    ssnit_employer_rate: rates.ssnit_employer_rate,
    paye_bands: rates.paye_bands.map((b) => ({ width: b.width, rate: b.rate })),
    effective_from: rates.effective_from,
    source: String(rates.source ?? "").slice(0, 200),
  };
  const now = new Date().toISOString();
  const { error } = await db
    .from("platform_settings")
    .upsert({ key: KEY, value, updated_at: now, updated_by: by }, { onConflict: "key" });
  if (error) return error.message;
  await db.from("platform_settings_history").insert({ key: KEY, value, changed_at: now, changed_by: by });
  return null;
}
