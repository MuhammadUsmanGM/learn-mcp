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
  pageSize?: number;
}

export interface ApprovalEventPayload {
  approvedByUserId: string;
  approvedAt: string;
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

export async function markReportRunStep(
  env: Env,
  tenant: Pick<TenantContext, "orgId" | "tier" | "dbBinding">,
  runId: string,
  status: "running" | "awaiting_approval" | "published" | "refused" | "failed",
  currentStep: string,
  extra?: { errorMessage?: string; refusalReason?: string }
): Promise<void> {
  await forTenant(env, tenant, async (client) => {
    await client.query(
      `UPDATE public.report_runs
       SET status = $3,
           current_step = $4,
           error_message = COALESCE($5, error_message),
           refusal_reason = COALESCE($6, refusal_reason),
           updated_at = NOW()
       WHERE org_id = $1 AND run_id = $2`,
      [
        tenant.orgId,
        runId,
        status,
        currentStep,
        extra?.errorMessage ?? null,
        extra?.refusalReason ?? null,
      ]
    );
  });
}

/**
 * Reads one deterministic page of non-cancelled order lines for a calendar year
 * through the tenant router under forced RLS. Safe to retry (read-only).
 */
export async function readSalesPage(
  env: Env,
  tenant: Pick<TenantContext, "orgId" | "tier" | "dbBinding">,
  year: number,
  limit: number,
  offset: number
): Promise<SalesOrderLine[]> {
  return forTenant(env, tenant, async (client) => {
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
         AND EXTRACT(YEAR FROM o.order_date)::int = $2
       ORDER BY o.id ASC, oi.line_number ASC
       LIMIT $3 OFFSET $4`,
      [tenant.orgId, year, limit, offset]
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
  lines: SalesOrderLine[]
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
 * Safe to retry: running twice updates the same row rather than creating duplicates.
 */
export async function saveDraftReport(
  env: Env,
  tenant: Pick<TenantContext, "orgId" | "userId" | "tier" | "dbBinding">,
  runId: string,
  year: number,
  summary: SalesReportSummary
): Promise<void> {
  await forTenant(env, tenant, async (client) => {
    await client.query(
      `INSERT INTO public.sales_reports (
         org_id, run_id, owner_user_id, year, status,
         total_orders, total_revenue_pkr, by_month, by_product, by_customer
       )
       VALUES ($1, $2, $3, $4, 'awaiting_approval', $5, $6, $7::jsonb, $8::jsonb, $9::jsonb)
       ON CONFLICT (org_id, run_id) DO UPDATE SET
         total_orders = EXCLUDED.total_orders,
         total_revenue_pkr = EXCLUDED.total_revenue_pkr,
         by_month = EXCLUDED.by_month,
         by_product = EXCLUDED.by_product,
         by_customer = EXCLUDED.by_customer,
         updated_at = NOW()`,
      [
        tenant.orgId,
        runId,
        tenant.userId,
        year,
        summary.totalOrders,
        summary.totalRevenuePkr,
        JSON.stringify(summary.byMonth),
        JSON.stringify(summary.byProduct),
        JSON.stringify(summary.byCustomer),
      ]
    );

    await client.query(
      `UPDATE public.report_runs
       SET status = 'awaiting_approval',
           current_step = 'wait-for-approval',
           updated_at = NOW()
       WHERE org_id = $1 AND run_id = $2`,
      [tenant.orgId, runId]
    );
  });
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

/**
 * Re-checks live company membership & admin role in D1 right before publishing.
 * If either the approver is no longer an admin/owner or the starter is no longer
 * a member, refuses the run without publishing.
 */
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
    await markRefused(env, tenant, runId, authCheck.reason);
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

async function markRefused(
  env: Env,
  tenant: Pick<TenantContext, "orgId" | "tier" | "dbBinding">,
  runId: string,
  reason: string
): Promise<void> {
  await forTenant(env, tenant, async (client) => {
    await client.query(
      `UPDATE public.sales_reports
       SET status = 'refused',
           updated_at = NOW()
       WHERE org_id = $1 AND run_id = $2`,
      [tenant.orgId, runId]
    );

    await client.query(
      `UPDATE public.report_runs
       SET status = 'refused',
           current_step = 'refused',
           refusal_reason = $3,
           updated_at = NOW()
       WHERE org_id = $1 AND run_id = $2`,
      [tenant.orgId, runId, reason]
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
    status: "published" | "refused";
    reason?: string;
    totalOrders?: number;
    totalRevenuePkr?: number;
  }> {
    const { tenant, runId, year } = event.payload;
    const pageSize = Math.min(
      Math.max(event.payload.pageSize ?? DEFAULT_PAGE_SIZE, 10),
      200
    );

    await step.do("mark-running", async () => {
      await markReportRunStep(envStub(this.env), tenant, runId, "running", "read-sales-pages");
    });

    const allLines: SalesOrderLine[] = [];
    for (let page = 0; page < MAX_PAGES; page++) {
      const offset = page * pageSize;
      const rows = await step.do(`read-sales-page-${page + 1}`, async () =>
        readSalesPage(this.env, tenant, year, pageSize, offset)
      );
      allLines.push(...rows);
      if (rows.length < pageSize) {
        break;
      }
    }

    const summary = await step.do("compute-report", async () =>
      computeSalesReport(year, allLines)
    );

    await step.do("save-draft-report", async () => {
      await saveDraftReport(this.env, tenant, runId, year, summary);
    });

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
        await markRefused(this.env, tenant, runId, reason);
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

function envStub(env: Env): Env {
  return env;
}
