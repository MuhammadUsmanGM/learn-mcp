import { z } from "zod";
import { forTenant } from "./db";
import { type TenantContext, tenantKey } from "./tenant";

export const SUPPORTED_CURRENCIES = ["PKR", "USD", "EUR", "GBP", "AED"] as const;

export const CompanySettingsSchema = z.object({
  orgId: z.string(),
  currency: z.enum(SUPPORTED_CURRENCIES),
  fiscalYearStartMonth: z.number().int().min(1).max(12),
  salesThresholdPkr: z.number().nonnegative(),
  updatedAt: z.string(),
});

export type CompanySettings = z.infer<typeof CompanySettingsSchema>;

export const UpdateCompanySettingsInputSchema = z.object({
  currency: z
    .enum(SUPPORTED_CURRENCIES)
    .optional()
    .describe("Display currency code: PKR, USD, EUR, GBP, or AED."),
  fiscalYearStartMonth: z
    .number()
    .int()
    .min(1)
    .max(12)
    .optional()
    .describe("Month number (1–12) when the company's fiscal year starts (default 7 for July)."),
  salesThresholdPkr: z
    .number()
    .min(0)
    .max(100_000_000)
    .optional()
    .describe("Sales alert / approval threshold in PKR (default 100000)."),
});

const DEFAULT_SETTINGS = {
  currency: "PKR" as const,
  fiscalYearStartMonth: 7,
  salesThresholdPkr: 100_000,
};

const CACHE_TTL_SECONDS = 300;

export async function getCompanySettings(
  env: Env,
  ctx: TenantContext
): Promise<{ settings: CompanySettings; source: "cache" | "database" }> {
  const key = tenantKey(ctx, "settings");
  const cached = await env.SETTINGS_CACHE.get(key);
  if (cached) {
    const parsed = CompanySettingsSchema.safeParse(JSON.parse(cached));
    if (parsed.success && parsed.data.orgId === ctx.orgId) {
      return { settings: parsed.data, source: "cache" };
    }
  }

  const settings = await forTenant(env, ctx, async (client) => {
    const res = await client.query<{
      org_id: string;
      currency: string;
      fiscal_year_start_month: number;
      sales_threshold_pkr: string;
      updated_at: string;
    }>(
      `SELECT org_id, currency, fiscal_year_start_month, sales_threshold_pkr::text AS sales_threshold_pkr, updated_at::text AS updated_at
       FROM public.company_settings
       WHERE org_id = $1
       LIMIT 1`,
      [ctx.orgId]
    );

    const row = res.rows[0];
    if (!row) {
      return {
        orgId: ctx.orgId,
        ...DEFAULT_SETTINGS,
        updatedAt: new Date().toISOString(),
      };
    }

    return {
      orgId: row.org_id,
      currency: row.currency as CompanySettings["currency"],
      fiscalYearStartMonth: row.fiscal_year_start_month,
      salesThresholdPkr: Number(row.sales_threshold_pkr),
      updatedAt: row.updated_at,
    };
  });

  await env.SETTINGS_CACHE.put(key, JSON.stringify(settings), {
    expirationTtl: CACHE_TTL_SECONDS,
  });

  return { settings, source: "database" };
}

export async function updateCompanySettings(
  env: Env,
  ctx: TenantContext,
  input: z.infer<typeof UpdateCompanySettingsInputSchema>
): Promise<CompanySettings> {
  const updated = await forTenant(env, ctx, async (client) => {
    const existing = await client.query<{
      currency: string;
      fiscal_year_start_month: number;
      sales_threshold_pkr: string;
    }>(
      `SELECT currency, fiscal_year_start_month, sales_threshold_pkr::text AS sales_threshold_pkr
       FROM public.company_settings
       WHERE org_id = $1
       LIMIT 1`,
      [ctx.orgId]
    );

    const curr = existing.rows[0];
    const nextCurrency =
      input.currency ??
      (curr?.currency as CompanySettings["currency"]) ??
      DEFAULT_SETTINGS.currency;
    const nextFiscal =
      input.fiscalYearStartMonth ??
      curr?.fiscal_year_start_month ??
      DEFAULT_SETTINGS.fiscalYearStartMonth;
    const nextThreshold =
      input.salesThresholdPkr ??
      (curr ? Number(curr.sales_threshold_pkr) : DEFAULT_SETTINGS.salesThresholdPkr);

    const res = await client.query<{
      org_id: string;
      currency: string;
      fiscal_year_start_month: number;
      sales_threshold_pkr: string;
      updated_at: string;
    }>(
      `INSERT INTO public.company_settings (org_id, currency, fiscal_year_start_month, sales_threshold_pkr, updated_at)
       VALUES ($1, $2, $3, $4, NOW())
       ON CONFLICT (org_id) DO UPDATE SET
         currency = EXCLUDED.currency,
         fiscal_year_start_month = EXCLUDED.fiscal_year_start_month,
         sales_threshold_pkr = EXCLUDED.sales_threshold_pkr,
         updated_at = NOW()
       RETURNING org_id, currency, fiscal_year_start_month, sales_threshold_pkr::text AS sales_threshold_pkr, updated_at::text AS updated_at`,
      [ctx.orgId, nextCurrency, nextFiscal, nextThreshold]
    );

    const row = res.rows[0];
    return {
      orgId: row.org_id,
      currency: row.currency as CompanySettings["currency"],
      fiscalYearStartMonth: row.fiscal_year_start_month,
      salesThresholdPkr: Number(row.sales_threshold_pkr),
      updatedAt: row.updated_at,
    };
  });

  // Invalidate tenant-scoped cache entry on every update
  await env.SETTINGS_CACHE.delete(tenantKey(ctx, "settings"));
  return updated;
}
