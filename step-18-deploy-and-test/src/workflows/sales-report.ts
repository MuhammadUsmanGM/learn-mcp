import {
  WorkflowEntrypoint,
  type WorkflowEvent,
  type WorkflowStep,
} from "cloudflare:workers";
import { forTenant } from "../db";
import { type TenantContext, resolveTenantContext } from "../tenant";

export interface SalesReportParams {
  tenant: TenantContext;
  runId: string;
  year: number;
  months?: number;
  requireApproval?: boolean;
  pageSize?: number;
}

export interface ApprovalEventPayload {
  approvedByUserId: string;
  approvedAt: string;
}

export interface LargeReportConfirmPayload {
  userId: string;
  orgId: string;
  confirm: boolean;
  respondedAt: string;
}

export interface SalesOrderLine {
  orderId: string;
  orderDate: string;
  customerId: string;
  customerName: string;
  sku: string;
  productName: string;
  quantity: number;
  unitPricePkr: number;
}

export interface SalesReportSummary {
  year: number;
  months?: number;
  totalOrders: number;
  totalRevenuePkr: number;
  byMonth: Array<{ month: string; orderCount: number; revenuePkr: number }>;
  byProduct: Array<{
    sku: string;
    productName: string;
    unitsSold: number;
    revenuePkr: number;
  }>;
  byCustomer: Array<{
    customerId: string;
    customerName: string;
    orderCount: number;
    revenuePkr: number;
  }>;
}

const DEFAULT_PAGE_SIZE = 100;
const MAX_PAGES = 50;

export async function markReportRunProgress(
  env: Env,
  tenant: Pick<TenantContext, "orgId" | "tier" | "dbBinding">,
  runId: string,
  status:
    | "running"
    | "input_required"
    | "awaiting_approval"
    | "published"
    | "refused"
    | "failed"
    | "cancelled",
  currentStep: string,
  progressPercent: number,
  progressMessage: string,
  extra?: {
    errorMessage?: string;
    refusalReason?: string;
    inputRequiredPayload?: Record<string, unknown> | null;
  }
): Promise<void> {
  await forTenant(env, tenant, async (client) => {
    await client.query(
      `UPDATE public.report_runs
       SET status = $3,
           current_step = $4,
           progress_percent = $5,
           progress_message = $6,
           error_message = COALESCE($7, error_message),
           refusal_reason = COALESCE($8, refusal_reason),
           input_required_payload = CASE
             WHEN $9::jsonb IS NOT NULL THEN $9::jsonb
             WHEN $3 <> 'input_required' THEN NULL
             ELSE input_required_payload
           END,
           updated_at = NOW()
       WHERE org_id = $1 AND run_id = $2`,
      [
        tenant.orgId,
        runId,
        status,
        currentStep,
        progressPercent,
        progressMessage,
        extra?.errorMessage ?? null,
        extra?.refusalReason ?? null,
        extra?.inputRequiredPayload
          ? JSON.stringify(extra.inputRequiredPayload)
          : null,
      ]
    );
  });
}

export async function estimateOrderCount(
  env: Env,
  tenant: Pick<TenantContext, "orgId" | "tier" | "dbBinding">,
  year: number,
  months: number
): Promise<number> {
  return forTenant(env, tenant, async (client) => {
    const res = await client.query<{ cnt: string | number }>(
      `SELECT COUNT(*)::int AS cnt
       FROM public.orders o
       WHERE o.org_id = $1
         AND o.status <> 'cancelled'
         AND o.order_date >= (MAKE_DATE($2, 12, 31) - ($3 || ' months')::interval)::date
         AND o.order_date <= MAKE_DATE($2, 12, 31)`,
      [tenant.orgId, year, String(months)]
    );
    return Number(res.rows[0]?.cnt ?? 0);
  });
}

/**
 * Reads one deterministic page of non-cancelled order lines for the requested
 * window through the tenant router under forced RLS. Safe to retry (read-only).
 */
export async function readSalesPage(
  env: Env,
  tenant: Pick<TenantContext, "orgId" | "tier" | "dbBinding">,
  year: number,
  limit: number,
  offset: number,
  months = 12
): Promise<SalesOrderLine[]> {
  return forTenant(env, tenant, async (client) => {
    const dateFilter =
      months === 12
        ? `EXTRACT(YEAR FROM o.order_date)::int = $2`
        : `o.order_date >= (MAKE_DATE($2, 12, 31) - ($5 || ' months')::interval)::date AND o.order_date <= MAKE_DATE($2, 12, 31)`;

    const params: unknown[] =
      months === 12
        ? [tenant.orgId, year, limit, offset]
        : [tenant.orgId, year, limit, offset, String(months)];

    const res = await client.query<{
      order_id: string;
      order_date: string | Date;
      customer_id: string;
      customer_name: string;
      sku: string;
      product_name: string;
      quantity: number;
      unit_price_pkr: string | number;
    }>(
      `SELECT
         o.id AS order_id,
         TO_CHAR(o.order_date, 'YYYY-MM-DD') AS order_date,
         c.id AS customer_id,
         c.name AS customer_name,
         p.sku AS sku,
         p.name AS product_name,
         oi.quantity::int AS quantity,
         oi.unit_price_pkr::float8 AS unit_price_pkr
       FROM public.orders o
       JOIN public.order_items oi
         ON oi.org_id = o.org_id AND oi.order_id = o.id
       JOIN public.customers c
         ON c.org_id = o.org_id AND c.id = o.customer_id
       JOIN public.products p
         ON p.org_id = o.org_id AND p.id = oi.product_id
       WHERE o.org_id = $1
         AND o.status <> 'cancelled'
         AND ${dateFilter}
       ORDER BY o.id ASC, oi.line_number ASC
       LIMIT $3 OFFSET $4`,
      params
    );

    return res.rows.map((r) => ({
      orderId: r.order_id,
      orderDate:
        typeof r.order_date === "string"
          ? r.order_date
          : r.order_date.toISOString().slice(0, 10),
      customerId: r.customer_id,
      customerName: r.customer_name,
      sku: r.sku,
      productName: r.product_name,
      quantity: Number(r.quantity),
      unitPricePkr: Number(r.unit_price_pkr),
    }));
  });
}

/**
 * Pure deterministic aggregation of order lines into monthly, product, and customer totals.
 */
export function computeSalesReport(
  year: number,
  lines: SalesOrderLine[],
  months = 12
): SalesReportSummary {
  const orderIds = new Set<string>();
  let totalRevenue = 0;

  const monthMap = new Map<
    string,
    { orders: Set<string>; revenuePkr: number }
  >();
  const productMap = new Map<
    string,
    { sku: string; productName: string; unitsSold: number; revenuePkr: number }
  >();
  const customerMap = new Map<
    string,
    {
      customerId: string;
      customerName: string;
      orders: Set<string>;
      revenuePkr: number;
    }
  >();

  for (const line of lines) {
    const lineRevenue = line.quantity * line.unitPricePkr;
    totalRevenue += lineRevenue;
    orderIds.add(line.orderId);

    const monthKey = line.orderDate.slice(0, 7);
    const m = monthMap.get(monthKey) ?? {
      orders: new Set<string>(),
      revenuePkr: 0,
    };
    m.orders.add(line.orderId);
    m.revenuePkr += lineRevenue;
    monthMap.set(monthKey, m);

    const p = productMap.get(line.sku) ?? {
      sku: line.sku,
      productName: line.productName,
      unitsSold: 0,
      revenuePkr: 0,
    };
    p.unitsSold += line.quantity;
    p.revenuePkr += lineRevenue;
    productMap.set(line.sku, p);

    const c = customerMap.get(line.customerId) ?? {
      customerId: line.customerId,
      customerName: line.customerName,
      orders: new Set<string>(),
      revenuePkr: 0,
    };
    c.orders.add(line.orderId);
    c.revenuePkr += lineRevenue;
    customerMap.set(line.customerId, c);
  }

  return {
    year,
    months,
    totalOrders: orderIds.size,
    totalRevenuePkr: Math.round(totalRevenue * 100) / 100,
    byMonth: Array.from(monthMap.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([month, v]) => ({
        month,
        orderCount: v.orders.size,
        revenuePkr: Math.round(v.revenuePkr * 100) / 100,
      })),
    byProduct: Array.from(productMap.values())
      .sort((a, b) => b.revenuePkr - a.revenuePkr || a.sku.localeCompare(b.sku))
      .map((p) => ({
        ...p,
        revenuePkr: Math.round(p.revenuePkr * 100) / 100,
      })),
    byCustomer: Array.from(customerMap.values())
      .sort(
        (a, b) =>
          b.revenuePkr - a.revenuePkr ||
          a.customerId.localeCompare(b.customerId)
      )
      .map((c) => ({
        customerId: c.customerId,
        customerName: c.customerName,
        orderCount: c.orders.size,
        revenuePkr: Math.round(c.revenuePkr * 100) / 100,
      })),
  };
}

/**
 * Idempotent upsert of the draft report keyed by (org_id, run_id).
 */
export async function saveDraftReport(
  env: Env,
  tenant: Pick<TenantContext, "orgId" | "userId" | "tier" | "dbBinding">,
  runId: string,
  year: number,
  summary: SalesReportSummary,
  nextStatus: "awaiting_approval" | "published" = "awaiting_approval"
): Promise<void> {
  await forTenant(env, tenant, async (client) => {
    await client.query(
      `INSERT INTO public.sales_reports (
         org_id, run_id, owner_user_id, year, status,
         total_orders, total_revenue_pkr, by_month, by_product, by_customer,
         approved_by, published_at
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb, $10::jsonb,
               CASE WHEN $5 = 'published' THEN $3 ELSE NULL END,
               CASE WHEN $5 = 'published' THEN NOW() ELSE NULL END)
       ON CONFLICT (org_id, run_id) DO UPDATE SET
         status = EXCLUDED.status,
         total_orders = EXCLUDED.total_orders,
         total_revenue_pkr = EXCLUDED.total_revenue_pkr,
         by_month = EXCLUDED.by_month,
         by_product = EXCLUDED.by_product,
         by_customer = EXCLUDED.by_customer,
         approved_by = COALESCE(EXCLUDED.approved_by, public.sales_reports.approved_by),
         published_at = COALESCE(EXCLUDED.published_at, public.sales_reports.published_at),
         updated_at = NOW()`,
      [
        tenant.orgId,
        runId,
        tenant.userId,
        year,
        nextStatus,
        summary.totalOrders,
        summary.totalRevenuePkr,
        JSON.stringify(summary.byMonth),
        JSON.stringify(summary.byProduct),
        JSON.stringify(summary.byCustomer),
      ]
    );

    await client.query(
      `UPDATE public.report_runs
       SET status = $3,
           current_step = CASE WHEN $3 = 'published' THEN 'published' ELSE 'wait-for-approval' END,
           progress_percent = CASE WHEN $3 = 'published' THEN 100 ELSE 85 END,
           progress_message = CASE
             WHEN $3 = 'published' THEN 'Report completed and published.'
             ELSE 'Draft report saved; awaiting manager approval.'
           END,
           published_at = CASE WHEN $3 = 'published' THEN NOW() ELSE published_at END,
           updated_at = NOW()
       WHERE org_id = $1 AND run_id = $2`,
      [tenant.orgId, runId, nextStatus]
    );
  });
}

/**
 * Verifies that an answer to input_required comes from the same user and company
 * that started the task AND that the user is still a member of that company.
 */
export async function verifyTaskInputAuthority(
  authDb: D1Database,
  starterTenant: TenantContext,
  payload: LargeReportConfirmPayload
): Promise<{ allowed: true } | { allowed: false; reason: string }> {
  if (payload.orgId !== starterTenant.orgId || payload.userId !== starterTenant.userId) {
    return {
      allowed: false,
      reason: "Task cancelled: response did not come from the user and company that started the task.",
    };
  }

  const liveMember = await resolveTenantContext(
    authDb,
    starterTenant.userId,
    starterTenant.orgId,
    starterTenant.requestId
  );

  if (!liveMember) {
    return {
      allowed: false,
      reason: "Task cancelled: user is no longer a member of this company.",
    };
  }

  if (!payload.confirm) {
    return {
      allowed: false,
      reason: "Task cancelled by user during confirmation.",
    };
  }

  return { allowed: true };
}

export async function verifyPublishAuthority(
  authDb: D1Database,
  starterTenant: TenantContext,
  approvedByUserId: string
): Promise<{ allowed: true } | { allowed: false; reason: string }> {
  const liveApprover = await resolveTenantContext(
    authDb,
    approvedByUserId,
    starterTenant.orgId,
    starterTenant.requestId
  );

  if (!liveApprover || liveApprover.role !== "admin") {
    return {
      allowed: false,
      reason:
        "Approver is no longer an admin of this company at publish time.",
    };
  }

  const liveStarter = await resolveTenantContext(
    authDb,
    starterTenant.userId,
    starterTenant.orgId,
    starterTenant.requestId
  );

  if (!liveStarter) {
    return {
      allowed: false,
      reason:
        "Report starter is no longer a member of this company at publish time.",
    };
  }

  return { allowed: true };
}

export async function publishReportWithAuthorityCheck(
  env: Env,
  tenant: TenantContext,
  runId: string,
  approvedByUserId: string
): Promise<{ status: "published" | "refused"; reason?: string }> {
  const authCheck = await verifyPublishAuthority(
    env.AUTH_DB,
    tenant,
    approvedByUserId
  );

  if (!authCheck.allowed) {
    await markReportStatus(env, tenant, runId, "refused", authCheck.reason);
    return { status: "refused", reason: authCheck.reason };
  }

  await forTenant(env, tenant, async (client) => {
    await client.query(
      `UPDATE public.sales_reports
       SET status = 'published',
           approved_by = $3,
           published_at = NOW(),
           updated_at = NOW()
       WHERE org_id = $1 AND run_id = $2`,
      [tenant.orgId, runId, approvedByUserId]
    );

    await client.query(
      `UPDATE public.report_runs
       SET status = 'published',
           current_step = 'published',
           progress_percent = 100,
           progress_message = 'Report approved and published.',
           approved_by = $3,
           approved_at = COALESCE(approved_at, NOW()),
           published_at = NOW(),
           updated_at = NOW()
       WHERE org_id = $1 AND run_id = $2`,
      [tenant.orgId, runId, approvedByUserId]
    );
  });

  return { status: "published" };
}

export async function markReportStatus(
  env: Env,
  tenant: Pick<TenantContext, "orgId" | "tier" | "dbBinding">,
  runId: string,
  status: "refused" | "cancelled",
  reason: string
): Promise<void> {
  await forTenant(env, tenant, async (client) => {
    await client.query(
      `UPDATE public.sales_reports
       SET status = $3,
           updated_at = NOW()
       WHERE org_id = $1 AND run_id = $2`,
      [tenant.orgId, runId, status]
    );

    await client.query(
      `UPDATE public.report_runs
       SET status = $3,
           current_step = $3,
           progress_message = $4,
           refusal_reason = $4,
           input_required_payload = NULL,
           updated_at = NOW()
       WHERE org_id = $1 AND run_id = $2`,
      [tenant.orgId, runId, status, reason]
    );
  });
}

export class SalesReportWorkflow extends WorkflowEntrypoint<
  Env,
  SalesReportParams
> {
  async run(
    event: WorkflowEvent<SalesReportParams>,
    step: WorkflowStep
  ): Promise<{
    runId: string;
    status: "published" | "refused" | "cancelled";
    reason?: string;
    totalOrders?: number;
    totalRevenuePkr?: number;
  }> {
    const { tenant, runId, year } = event.payload;
    const months = Math.min(Math.max(event.payload.months ?? 12, 1), 36);
    const requireApproval = event.payload.requireApproval ?? true;
    const pageSize = Math.min(
      Math.max(event.payload.pageSize ?? DEFAULT_PAGE_SIZE, 10),
      200
    );

    await step.do("mark-running", async () => {
      await markReportRunProgress(
        this.env,
        tenant,
        runId,
        "running",
        "read-sales-pages",
        10,
        `Starting ${months}-month sales report for ${year}.`
      );
    });

    if (months > 12) {
      const estimatedOrders = await step.do("estimate-report-size", async () => {
        const count = await estimateOrderCount(this.env, tenant, year, months);
        await markReportRunProgress(
          this.env,
          tenant,
          runId,
          "input_required",
          "input_required",
          15,
          `This ${months}-month report covers ~${count} orders (>12 months). Confirmation required via tasks/update.`,
          {
            inputRequiredPayload: {
              message: `This report spans ${months} months (~${count} orders). Confirm to continue.`,
              months,
              estimatedOrders: count,
              requestedSchema: {
                type: "object",
                properties: {
                  confirmLargeReport: {
                    type: "boolean",
                    title: "Confirm large report",
                    description: `Proceed with generating the ${months}-month report?`,
                  },
                },
                required: ["confirmLargeReport"],
              },
            },
          }
        );
        return count;
      });

      let confirmPayload: LargeReportConfirmPayload | null = null;
      try {
        const confirmEvent = await step.waitForEvent<LargeReportConfirmPayload>(
          "wait-for-large-report-confirm",
          {
            type: "large-report-confirm",
            timeout: "7 days",
          }
        );
        confirmPayload = confirmEvent.payload;
      } catch {
        const reason = `Large report (${months} months, ~${estimatedOrders} orders) confirmation timed out.`;
        await step.do("mark-confirm-timeout", async () => {
          await markReportStatus(this.env, tenant, runId, "cancelled", reason);
        });
        return { runId, status: "cancelled", reason };
      }

      const inputAuth = await step.do("verify-input-authority", async () =>
        verifyTaskInputAuthority(this.env.AUTH_DB, tenant, confirmPayload)
      );

      if (!inputAuth.allowed) {
        await step.do("mark-input-cancelled", async () => {
          await markReportStatus(
            this.env,
            tenant,
            runId,
            "cancelled",
            inputAuth.reason
          );
        });
        return { runId, status: "cancelled", reason: inputAuth.reason };
      }

      await step.do("mark-confirmed-running", async () => {
        await markReportRunProgress(
          this.env,
          tenant,
          runId,
          "running",
          "read-sales-pages",
          25,
          `Confirmed ${months}-month report; reading sales pages.`
        );
      });
    }

    const allLines: SalesOrderLine[] = [];
    for (let page = 0; page < MAX_PAGES; page++) {
      const offset = page * pageSize;
      const rows = await step.do(`read-sales-page-${page + 1}`, async () => {
        const pageRows = await readSalesPage(
          this.env,
          tenant,
          year,
          pageSize,
          offset,
          months
        );
        await markReportRunProgress(
          this.env,
          tenant,
          runId,
          "running",
          `read-sales-page-${page + 1}`,
          Math.min(55, 25 + (page + 1) * 10),
          `Read sales page ${page + 1} (${pageRows.length} line(s)).`
        );
        return pageRows;
      });
      allLines.push(...rows);
      if (rows.length < pageSize) {
        break;
      }
    }

    const summary = await step.do("compute-report", async () => {
      const computed = computeSalesReport(year, allLines, months);
      await markReportRunProgress(
        this.env,
        tenant,
        runId,
        "running",
        "compute-report",
        70,
        `Computed totals for ${computed.totalOrders} order(s).`
      );
      return computed;
    });

    await step.do("save-draft-report", async () => {
      await saveDraftReport(
        this.env,
        tenant,
        runId,
        year,
        summary,
        requireApproval ? "awaiting_approval" : "published"
      );
    });

    if (!requireApproval) {
      return {
        runId,
        status: "published",
        totalOrders: summary.totalOrders,
        totalRevenuePkr: summary.totalRevenuePkr,
      };
    }

    let approvalPayload: ApprovalEventPayload | null = null;
    try {
      const approvalEvent = await step.waitForEvent<ApprovalEventPayload>(
        "wait-for-approval",
        {
          type: "report-approval",
          timeout: "7 days",
        }
      );
      approvalPayload = approvalEvent.payload;
    } catch {
      const reason = "Report approval timed out after 7 days.";
      await step.do("mark-approval-timeout", async () => {
        await markReportStatus(this.env, tenant, runId, "refused", reason);
      });
      return { runId, status: "refused", reason };
    }

    const publishResult = await step.do("publish-report", async () =>
      publishReportWithAuthorityCheck(
        this.env,
        tenant,
        runId,
        approvalPayload.approvedByUserId
      )
    );

    return {
      runId,
      status: publishResult.status,
      ...(publishResult.reason ? { reason: publishResult.reason } : {}),
      totalOrders: summary.totalOrders,
      totalRevenuePkr: summary.totalRevenuePkr,
    };
  }
}
