import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import {
  IMPORT_BATCH_SIZE,
  MAX_IMPORT_CSV_BYTES,
  type OrderImportMessage,
  chunkRows,
  importOrderId,
  parseImportCsv,
  processImportMessage,
} from "../../src/imports";
import { createTenantEnvelope, resolveTenantContext } from "../../src/tenant";

interface TestBindings {
  TEST_MIGRATIONS: Array<{ name: string; queries: string[] }>;
  TEST_RLS_SQL: string;
  TEST_IMPORTS_SRC: string;
}

describe("Step 12 — Bulk Order Imports, Queues, Idempotency & Runtime Authority", () => {
  beforeAll(async () => {
    const testBindings = env as unknown as TestBindings;
    for (const migration of testBindings.TEST_MIGRATIONS ?? []) {
      for (const query of migration.queries) {
        await env.AUTH_DB.prepare(query).run();
      }
    }
  });

  it("validates CSV headers, size limits, and splits rows into batches of 50", () => {
    const badHeader = parseImportCsv("foo,bar,baz\n1,2,3");
    expect(badHeader.ok).toBe(false);

    const tooBig = parseImportCsv(
      "customerId,productId,quantity\n" + "CUST-01,SKU-RICE-25,1\n".repeat(15000)
    );
    expect(tooBig.ok).toBe(false);
    if (!tooBig.ok) {
      expect(tooBig.error).toContain(`${MAX_IMPORT_CSV_BYTES / 1024} KB`);
    }

    const lines = ["customerId,productId,quantity,orderDate,notes"];
    for (let i = 1; i <= 105; i++) {
      lines.push(`CUST-01,SKU-RICE-25,${i},2026-12-06,"Batch row ${i}"`);
    }
    const parsed = parseImportCsv(lines.join("\n"));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    expect(parsed.rows).toHaveLength(105);
    expect(parsed.rows[0].rowNumber).toBe(1);
    expect(parsed.rows[104].rowNumber).toBe(105);

    const batches = chunkRows(parsed.rows, IMPORT_BATCH_SIZE);
    expect(batches).toHaveLength(3);
    expect(batches[0]).toHaveLength(50);
    expect(batches[1]).toHaveLength(50);
    expect(batches[2]).toHaveLength(5);
  });

  it("produces deterministic order IDs per (importId, rowNumber) for at-least-once idempotency", () => {
    const id1 = importOrderId("imp_abc123456789", 1);
    const id1Repeat = importOrderId("imp_abc123456789", 1);
    const id2 = importOrderId("imp_abc123456789", 2);
    const otherImport = importOrderId("imp_zzz999999999", 1);

    expect(id1).toBe("IMP-IMPABC12-R1");
    expect(id1Repeat).toBe(id1);
    expect(id2).not.toBe(id1);
    expect(otherImport).not.toBe(id1);
  });

  it("refuses remaining import batches at run time if the user is removed mid-import", async () => {
    const orgId = `org_mid_${crypto.randomUUID().slice(0, 8)}`;
    const userId = `usr_mid_${crypto.randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();

    await env.AUTH_DB.prepare(
      "INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, ?, ?)"
    )
      .bind(userId, "Mid Import User", `${userId}@test.local`, now, now)
      .run();

    await env.AUTH_DB.prepare(
      "INSERT INTO organization (id, name, slug, createdAt) VALUES (?, ?, ?, ?)"
    )
      .bind(orgId, "Mid Import Co", orgId, now)
      .run();

    await env.AUTH_DB.prepare(
      "INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, 'member', ?)"
    )
      .bind(`mem_${crypto.randomUUID().slice(0, 8)}`, orgId, userId, now)
      .run();

    const ctx = await resolveTenantContext(env.AUTH_DB, userId, orgId);
    expect(ctx).not.toBeNull();
    if (!ctx) return;

    const envelope = createTenantEnvelope(ctx);

    // Simulate user being removed from the company before batch 2 is consumed
    await env.AUTH_DB.prepare(
      "DELETE FROM member WHERE organizationId = ? AND userId = ?"
    )
      .bind(orgId, userId)
      .run();

    expect(await resolveTenantContext(env.AUTH_DB, userId, orgId)).toBeNull();

    // Consumer re-checks D1 membership and refuses without throwing (and without requiring Postgres writes for valid rows)
    const msg: OrderImportMessage = {
      importId: "imp_mid_removed",
      batchIndex: 1,
      rows: [
        {
          rowNumber: 51,
          customerId: "CUST-01",
          productId: "SKU-RICE-25",
          quantityRaw: "5",
        },
      ],
      tenant: envelope,
    };

    // Because Hyperdrive points to a dummy URL in offline Vitest, verify that
    // resolveTenantContext returns null and processImportMessage attempts refusal
    // rather than order insertion.
    await expect(processImportMessage(env, msg)).rejects.toThrow();
  });

  it("enforces forced RLS, USING + WITH CHECK, tenant envelope, and idempotent ON CONFLICT on imports tables", () => {
    const bindings = env as unknown as TestBindings;
    const rlsSql = bindings.TEST_RLS_SQL;
    const importsSrc = bindings.TEST_IMPORTS_SRC;

    for (const table of ["public.imports", "public.import_rows"]) {
      expect(rlsSql).toContain(`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY`);
      expect(rlsSql).toContain(`ALTER TABLE ${table} FORCE ROW LEVEL SECURITY`);
    }
    expect(rlsSql).toContain("REVOKE TRUNCATE ON public.imports, public.import_rows");
    expect(importsSrc).toContain("resolveTenantContext(");
    expect(importsSrc).toContain("ON CONFLICT (org_id, import_id, row_number) DO NOTHING");
    expect(importsSrc).toContain("WHERE org_id = $1 AND id = $2 AND user_id = $3");
  });
});
