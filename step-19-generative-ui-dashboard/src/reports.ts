import { z } from "zod";
import { forTenant } from "./db";
import { withSpan } from "./observability";
import { type TenantContext, resolveTenantContext } from "./tenant";
import type { SalesReportParams } from "./workflows/sales-report";

export const StartSalesReportInputSchema = z.object({
  year: z
    .number()
    .int()
    .min(2000)
    .max(2100)
    .default(2026)
    .describe("Calendar year to aggregate in the durable sales report (default 2026)."),
  months: z
    .number()
    .int()
    .min(1)
    .max(36)
    .default(12)
    .describe("Number of months to include (default 12; >12 triggers input_required confirmation)."),
});

export const GenerateSalesReportTaskInputSchema = z.object({
  year: z
    .number()
    .int()
    .min(2000)
    .max(2100)
    .default(2026)
    .describe("End calendar year for the durable sales report (default 2026)."),
  months: z
    .number()
    .int()
    .min(1)
    .max(36)
    .default(12)
    .describe("Number of months to cover (default 12; >12 pauses in input_required for user confirmation)."),
  requireApproval: z
    .boolean()
    .default(false)
    .describe("When true, pauses after draft generation for approve_report; defaults to false for MCP Tasks."),
});

export const GetReportStatusInputSchema = z.object({
  runId: z
    .string()
    .min(1)
    .describe("Workflow run ID / task ID (e.g. rep_...)."),
});

export const ApproveReportInputSchema = z.object({
  runId: z
    .string()
    .min(1)
    .describe("Workflow run ID awaiting manager approval (e.g. rep_...)."),
});

export interface StartReportResult {
  runId: string;
  year: number;
  months: number;
  status: "queued";
}

export interface ReportStatusResult {
  runId: string;
  year: number;
  months: number;
  startedBy: string;
  status: string;
  currentStep: string;
  progressPercent: number;
  progressMessage: string | null;
  inputRequiredPayload: Record<string, unknown> | null;
  workflowStatus: string | null;
  errorMessage: string | null;
  refusalReason: string | null;
  approvedBy: string | null;
  createdAt: string;
  updatedAt: string;
  publishedAt: string | null;
  summary: {
    totalOrders: number;
    totalRevenuePkr: number;
    byMonth: unknown[];
    byProduct: unknown[];
    byCustomer: unknown[];
  } | null;
}

export async function startSalesReport(
  env: Env,
  tenant: TenantContext,
  year: number,
  options?: { months?: number; requireApproval?: boolean }
): Promise<StartReportResult> {
  if (!env.SALES_REPORT_WORKFLOW) {
    throw new Error("SALES_REPORT_WORKFLOW binding is not configured.");
  }

  const months = options?.months ?? 12;
  const requireApproval = options?.requireApproval ?? true;
  const runId = `rep_${crypto.randomUUID().slice(0, 12)}`;

  await forTenant(env, tenant, async (client) => {
    await client.query(
      `INSERT INTO public.report_runs (
         org_id, run_id, started_by, year, months, status, current_step,
         progress_percent, progress_message
       )
       VALUES ($1, $2, $3, $4, $5, 'queued', 'queued', 0, 'Queued durable sales report.')`,
      [tenant.orgId, runId, tenant.userId, year, months]
    );
  });

  const params: SalesReportParams = {
    tenant,
    runId,
    year,
    months,
    requireApproval,
  };

  await withSpan(
    "workflow.start_sales_report",
    {
      traceId: tenant.requestId,
      orgId: tenant.orgId,
      attributes: { runId, year, months },
    },
    async () => {
      await env.SALES_REPORT_WORKFLOW.create({
        id: runId,
        params,
      });
    }
  );

  return {
    runId,
    year,
    months,
    status: "queued",
  };
}

export async function getReportStatus(
  env: Env,
  tenant: TenantContext,
  runId: string
): Promise<ReportStatusResult | null> {
  const row = await forTenant(env, tenant, async (client) => {
    const res = await client.query<{
      run_id: string;
      year: number;
      months: number;
      started_by: string;
      status: string;
      current_step: string;
      progress_percent: number;
      progress_message: string | null;
      input_required_payload: Record<string, unknown> | null;
      error_message: string | null;
      refusal_reason: string | null;
      approved_by: string | null;
      created_at: string | Date;
      updated_at: string | Date;
      published_at: string | Date | null;
      total_orders: number | null;
      total_revenue_pkr: string | number | null;
      by_month: unknown[] | null;
      by_product: unknown[] | null;
      by_customer: unknown[] | null;
    }>(
      `SELECT
         r.run_id,
         r.year,
         r.months,
         r.started_by,
         r.status,
         r.current_step,
         r.progress_percent,
         r.progress_message,
         r.input_required_payload,
         r.error_message,
         r.refusal_reason,
         r.approved_by,
         r.created_at,
         r.updated_at,
         r.published_at,
         s.total_orders,
         s.total_revenue_pkr,
         s.by_month,
         s.by_product,
         s.by_customer
       FROM public.report_runs r
       LEFT JOIN public.sales_reports s
         ON s.org_id = r.org_id AND s.run_id = r.run_id
       WHERE r.org_id = $1 AND r.run_id = $2
       LIMIT 1`,
      [tenant.orgId, runId]
    );
    return res.rows[0] ?? null;
  });

  if (!row) {
    return null;
  }

  let workflowStatus: string | null = null;
  let workflowError: string | null = null;
  if (env.SALES_REPORT_WORKFLOW) {
    try {
      const instance = await env.SALES_REPORT_WORKFLOW.get(runId);
      const st = await instance.status();
      workflowStatus = st.status;
      if (st.status === "errored" && st.error?.message) {
        workflowError = st.error.message;
      }
    } catch {
      workflowStatus = null;
    }
  }

  const effectiveStatus =
    workflowStatus === "errored" &&
    row.status !== "published" &&
    row.status !== "refused" &&
    row.status !== "cancelled"
      ? "failed"
      : row.status;

  return {
    runId: row.run_id,
    year: Number(row.year),
    months: Number(row.months ?? 12),
    startedBy: row.started_by,
    status: effectiveStatus,
    currentStep: row.current_step,
    progressPercent: Number(row.progress_percent ?? 0),
    progressMessage: row.progress_message,
    inputRequiredPayload: row.input_required_payload ?? null,
    workflowStatus,
    errorMessage: row.error_message ?? workflowError,
    refusalReason: row.refusal_reason,
    approvedBy: row.approved_by,
    createdAt:
      row.created_at instanceof Date
        ? row.created_at.toISOString()
        : String(row.created_at),
    updatedAt:
      row.updated_at instanceof Date
        ? row.updated_at.toISOString()
        : String(row.updated_at),
    publishedAt:
      row.published_at instanceof Date
        ? row.published_at.toISOString()
        : row.published_at,
    summary:
      row.total_orders !== null
        ? {
            totalOrders: Number(row.total_orders),
            totalRevenuePkr: Number(row.total_revenue_pkr ?? 0),
            byMonth: Array.isArray(row.by_month) ? row.by_month : [],
            byProduct: Array.isArray(row.by_product)
              ? row.by_product.slice(0, 10)
              : [],
            byCustomer: Array.isArray(row.by_customer)
              ? row.by_customer.slice(0, 10)
              : [],
          }
        : null,
  };
}

export async function approveReport(
  env: Env,
  tenant: TenantContext,
  runId: string
): Promise<{ ok: true; runId: string; approvedBy: string } | { ok: false; error: string }> {
  const liveTenant = await resolveTenantContext(
    env.AUTH_DB,
    tenant.userId,
    tenant.orgId,
    tenant.requestId
  );

  if (!liveTenant || liveTenant.role !== "admin") {
    return {
      ok: false,
      error: "Forbidden: only an admin of this company can approve a sales report.",
    };
  }

  const runRow = await forTenant(env, liveTenant, async (client) => {
    const res = await client.query<{ status: string; current_step: string }>(
      `SELECT status, current_step
       FROM public.report_runs
       WHERE org_id = $1 AND run_id = $2
       LIMIT 1`,
      [liveTenant.orgId, runId]
    );
    return res.rows[0] ?? null;
  });

  if (!runRow) {
    return {
      ok: false,
      error: "Report run not found for your company.",
    };
  }

  if (runRow.status !== "awaiting_approval") {
    return {
      ok: false,
      error: `Report run ${runId} is currently '${runRow.status}' (step: ${runRow.current_step}) and is not awaiting approval.`,
    };
  }

  if (!env.SALES_REPORT_WORKFLOW) {
    return {
      ok: false,
      error: "SALES_REPORT_WORKFLOW binding is not configured.",
    };
  }

  const instance = await env.SALES_REPORT_WORKFLOW.get(runId);
  await instance.sendEvent({
    type: "report-approval",
    payload: {
      approvedByUserId: liveTenant.userId,
      approvedAt: new Date().toISOString(),
    },
  });

  return {
    ok: true,
    runId,
    approvedBy: liveTenant.userId,
  };
}
