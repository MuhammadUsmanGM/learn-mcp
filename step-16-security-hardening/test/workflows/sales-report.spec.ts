import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { approveReport } from "../../src/reports";
import { resolveTenantContext } from "../../src/tenant";
import {
  computeSalesReport,
  verifyPublishAuthority,
} from "../../src/workflows/sales-report";

interface TestBindings {
  TEST_MIGRATIONS: Array<{ name: string; queries: string[] }>;
  TEST_RLS_SQL: string;
  TEST_WORKFLOW_SRC: string;
  TEST_REPORTS_SRC: string;
}

describe("Step 13 — Durable Sales Reports with Cloudflare Workflows & Runtime Authority", () => {
  beforeAll(async () => {
    const testBindings = env as unknown as TestBindings;
    for (const migration of testBindings.TEST_MIGRATIONS ?? []) {
      for (const query of migration.queries) {
        await env.AUTH_DB.prepare(query).run();
      }
    }
  });

  it("computes deterministic monthly, product, and customer totals from paged order lines", () => {
    const summary = computeSalesReport(2026, [
      {
        orderId: "ORD-1",
        orderDate: "2026-01-15",
        customerId: "CUST-01",
        customerName: "Karachi Foods",
        sku: "SKU-RICE-25",
        productName: "Basmati Rice 25kg",
        quantity: 2,
        unitPricePkr: 8500,
      },
      {
        orderId: "ORD-1",
        orderDate: "2026-01-15",
        customerId: "CUST-01",
        customerName: "Karachi Foods",
        sku: "SKU-OIL-05",
        productName: "Cooking Oil 5L",
        quantity: 1,
        unitPricePkr: 2700,
      },
      {
        orderId: "ORD-2",
        orderDate: "2026-02-10",
        customerId: "CUST-02",
        customerName: "Lahore Mart",
        sku: "SKU-RICE-25",
        productName: "Basmati Rice 25kg",
        quantity: 3,
        unitPricePkr: 8500,
      },
    ]);

    expect(summary.year).toBe(2026);
    expect(summary.totalOrders).toBe(2);
    expect(summary.totalRevenuePkr).toBe(45200);
    expect(summary.byMonth).toEqual([
      { month: "2026-01", orderCount: 1, revenuePkr: 19700 },
      { month: "2026-02", orderCount: 1, revenuePkr: 25500 },
    ]);
    expect(summary.byProduct[0]).toEqual({
      sku: "SKU-RICE-25",
      productName: "Basmati Rice 25kg",
      unitsSold: 5,
      revenuePkr: 42500,
    });
    expect(summary.byCustomer[0]).toEqual({
      customerId: "CUST-02",
      customerName: "Lahore Mart",
      orderCount: 1,
      revenuePkr: 25500,
    });
  });

  it("refuses publish at run time if the approver is demoted between approval and publish", async () => {
    const orgId = `org_wf_${crypto.randomUUID().slice(0, 8)}`;
    const starterId = `usr_starter_${crypto.randomUUID().slice(0, 8)}`;
    const approverId = `usr_approver_${crypto.randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();

    for (const [id, name] of [
      [starterId, "Starter Member"],
      [approverId, "Approver Admin"],
    ]) {
      await env.AUTH_DB.prepare(
        "INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, ?, ?)"
      )
        .bind(id, name, `${id}@test.local`, now, now)
        .run();
    }

    await env.AUTH_DB.prepare(
      "INSERT INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)"
    )
      .bind(orgId, "Workflow Co", orgId, now)
      .run();

    await env.AUTH_DB.prepare(
      "INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, 'member', ?)"
    )
      .bind(`mem_${crypto.randomUUID().slice(0, 8)}`, orgId, starterId, now)
      .run();

    await env.AUTH_DB.prepare(
      "INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, 'admin', ?)"
    )
      .bind(`mem_${crypto.randomUUID().slice(0, 8)}`, orgId, approverId, now)
      .run();

    const starterCtx = await resolveTenantContext(env.AUTH_DB, starterId, orgId);
    expect(starterCtx).not.toBeNull();
    if (!starterCtx) return;

    // Non-admin member cannot call approve_report
    const memberApprove = await approveReport(env, starterCtx, "rep_test_123");
    expect(memberApprove.ok).toBe(false);
    if (!memberApprove.ok) {
      expect(memberApprove.error).toContain("admin");
    }

    // While approver is admin, publish authority check succeeds
    const beforeDemotion = await verifyPublishAuthority(
      env.AUTH_DB,
      starterCtx,
      approverId
    );
    expect(beforeDemotion).toEqual({ allowed: true });

    // Demote approver from admin -> member between approval and publish
    await env.AUTH_DB.prepare(
      "UPDATE member SET role = 'member' WHERE organizationId = ? AND userId = ?"
    )
      .bind(orgId, approverId)
      .run();

    const afterDemotion = await verifyPublishAuthority(
      env.AUTH_DB,
      starterCtx,
      approverId
    );
    expect(afterDemotion.allowed).toBe(false);
    if (!afterDemotion.allowed) {
      expect(afterDemotion.reason).toContain("no longer an admin");
    }

    // Restore approver to admin, remove starter -> starter check also refuses
    await env.AUTH_DB.prepare(
      "UPDATE member SET role = 'admin' WHERE organizationId = ? AND userId = ?"
    )
      .bind(orgId, approverId)
      .run();
    await env.AUTH_DB.prepare(
      "DELETE FROM member WHERE organizationId = ? AND userId = ?"
    )
      .bind(orgId, starterId)
      .run();

    const afterStarterRemoved = await verifyPublishAuthority(
      env.AUTH_DB,
      starterCtx,
      approverId
    );
    expect(afterStarterRemoved.allowed).toBe(false);
    if (!afterStarterRemoved.allowed) {
      expect(afterStarterRemoved.reason).toContain("no longer a member");
    }
  });

  it("enforces forced RLS, idempotent upsert, waitForEvent, and tenant scoping on reports tables", () => {
    const bindings = env as unknown as TestBindings;
    const rlsSql = bindings.TEST_RLS_SQL;
    const workflowSrc = bindings.TEST_WORKFLOW_SRC;
    const reportsSrc = bindings.TEST_REPORTS_SRC;

    for (const table of ["public.report_runs", "public.sales_reports"]) {
      expect(rlsSql).toContain(`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY`);
      expect(rlsSql).toContain(`ALTER TABLE ${table} FORCE ROW LEVEL SECURITY`);
    }
    expect(rlsSql).toContain(
      "REVOKE TRUNCATE ON public.report_runs, public.sales_reports"
    );
    expect(workflowSrc).toContain("ON CONFLICT (org_id, run_id) DO UPDATE");
    expect(workflowSrc).toContain("step.waitForEvent");
    expect(workflowSrc).toContain("verifyPublishAuthority(");
    expect(reportsSrc).toContain("WHERE r.org_id = $1 AND r.run_id = $2");
    expect(reportsSrc).toContain("WHERE org_id = $1 AND run_id = $2");
  });
});
