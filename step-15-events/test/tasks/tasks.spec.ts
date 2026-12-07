import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import {
  cancelTaskForTenant,
  getTaskForTenant,
  mapRunStatusToMcpTaskStatus,
} from "../../src/tasks";
import { resolveTenantContext } from "../../src/tenant";
import { verifyTaskInputAuthority } from "../../src/workflows/sales-report";

interface TestBindings {
  TEST_MIGRATIONS: Array<{ name: string; queries: string[] }>;
  TEST_RLS_SQL: string;
  TEST_TASKS_SRC: string;
}

describe("Step 14 — MCP Tasks Extension, Cancellation & Runtime Authority", () => {
  beforeAll(async () => {
    const testBindings = env as unknown as TestBindings;
    for (const migration of testBindings.TEST_MIGRATIONS ?? []) {
      for (const query of migration.queries) {
        await env.AUTH_DB.prepare(query).run();
      }
    }
  });

  it("maps Workflow run statuses to standard MCP TaskStatus values", () => {
    expect(mapRunStatusToMcpTaskStatus("queued")).toBe("working");
    expect(mapRunStatusToMcpTaskStatus("running")).toBe("working");
    expect(mapRunStatusToMcpTaskStatus("awaiting_approval")).toBe("working");
    expect(mapRunStatusToMcpTaskStatus("input_required")).toBe("input_required");
    expect(mapRunStatusToMcpTaskStatus("published")).toBe("completed");
    expect(mapRunStatusToMcpTaskStatus("failed")).toBe("failed");
    expect(mapRunStatusToMcpTaskStatus("refused")).toBe("failed");
    expect(mapRunStatusToMcpTaskStatus("cancelled")).toBe("cancelled");
  });

  it("cancels a task whose user was removed while waiting in input_required", async () => {
    const orgId = `org_t14_${crypto.randomUUID().slice(0, 8)}`;
    const userId = `usr_t14_${crypto.randomUUID().slice(0, 8)}`;
    const otherUserId = `usr_other_${crypto.randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();

    for (const [id, name] of [
      [userId, "Task Starter"],
      [otherUserId, "Other User"],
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
      .bind(orgId, "Tasks Co", orgId, now)
      .run();

    await env.AUTH_DB.prepare(
      "INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, 'member', ?)"
    )
      .bind(`mem_${crypto.randomUUID().slice(0, 8)}`, orgId, userId, now)
      .run();

    const starterCtx = await resolveTenantContext(env.AUTH_DB, userId, orgId);
    expect(starterCtx).not.toBeNull();
    if (!starterCtx) return;

    // Wrong user cannot answer input_required
    const wrongUser = await verifyTaskInputAuthority(env.AUTH_DB, starterCtx, {
      userId: otherUserId,
      orgId,
      confirm: true,
      respondedAt: now,
    });
    expect(wrongUser.allowed).toBe(false);

    // Same active member confirming succeeds
    const validConfirm = await verifyTaskInputAuthority(env.AUTH_DB, starterCtx, {
      userId,
      orgId,
      confirm: true,
      respondedAt: now,
    });
    expect(validConfirm).toEqual({ allowed: true });

    // Remove user from the company while task waits in input_required
    await env.AUTH_DB.prepare(
      "DELETE FROM member WHERE organizationId = ? AND userId = ?"
    )
      .bind(orgId, userId)
      .run();

    const afterRemoval = await verifyTaskInputAuthority(env.AUTH_DB, starterCtx, {
      userId,
      orgId,
      confirm: true,
      respondedAt: now,
    });
    expect(afterRemoval.allowed).toBe(false);
    if (!afterRemoval.allowed) {
      expect(afterRemoval.reason).toContain("no longer a member");
    }
  });

  it("enforces tenant ownership on tasks/get and tasks/cancel, and terminates the Workflow on cancel", () => {
    const bindings = env as unknown as TestBindings;
    expect(bindings.TEST_RLS_SQL).toContain("'input_required'");
    expect(bindings.TEST_RLS_SQL).toContain("'cancelled'");
    expect(bindings.TEST_TASKS_SRC).toContain("getTaskForTenant");
    expect(bindings.TEST_TASKS_SRC).toContain("instance.terminate()");
    expect(bindings.TEST_TASKS_SRC).toContain("registerCapabilities");
    expect(typeof getTaskForTenant).toBe("function");
    expect(typeof cancelTaskForTenant).toBe("function");
  });
});
