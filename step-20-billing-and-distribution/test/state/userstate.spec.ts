import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { draftOrderId } from "../../src/draft";
import { tenantObjectName } from "../../src/tenant";
import {
  DRAFT_TTL_MS,
  RATE_WINDOW_MS,
  WRITE_LIMIT_PER_MINUTE,
} from "../../src/user-state";
import { enforceWriteLimit, getUserState } from "../../src/user-state-client";

const item = (productId: string, quantity: number) => ({
  productId,
  productName: `Product ${productId}`,
  unitPricePkr: 100,
  quantity,
});

function freshUser(orgId = "org_test_a") {
  return { orgId, userId: `user_${crypto.randomUUID()}` };
}

describe("Step 11 — UserState Durable Object: drafts, rate limit, alarms, isolation", () => {
  it("names each object from the verified company and user, so the same user ID in two companies never shares an object", async () => {
    const userId = `user_${crypto.randomUUID()}`;
    const a = { orgId: "org_alpha", userId };
    const b = { orgId: "org_beta", userId };

    expect(tenantObjectName(a)).toBe(`org:org_alpha:user:${userId}`);
    expect(tenantObjectName(b)).toBe(`org:org_beta:user:${userId}`);
    expect(
      env.USER_STATE.idFromName(tenantObjectName(a)).toString()
    ).not.toBe(env.USER_STATE.idFromName(tenantObjectName(b)).toString());

    await getUserState(env, a).addItem(item("SKU-RICE-25", 3), {
      customerId: "CUST-01",
    });

    expect(await getUserState(env, a).getDraft()).not.toBeNull();
    expect(await getUserState(env, b).getDraft()).toBeNull();

    // Same company, different user: also separate.
    const other = { orgId: "org_alpha", userId: `user_${crypto.randomUUID()}` };
    expect(await getUserState(env, other).getDraft()).toBeNull();
  });

  it("builds a draft over several calls, merges repeated products, and clears only the draft that was submitted", async () => {
    const u = freshUser();
    const state = getUserState(env, u);

    const first = await state.addItem(item("SKU-RICE-25", 2), {
      customerId: "CUST-01",
    });
    expect(first.ok).toBe(true);
    await state.addItem(item("SKU-OIL-05", 1));
    const merged = await state.addItem(item("SKU-RICE-25", 3), {
      notes: "Deliver Monday",
    });

    expect(merged.ok).toBe(true);
    if (!merged.ok) return;
    expect(merged.draft.items).toHaveLength(2);
    expect(
      merged.draft.items.find((i) => i.productId === "SKU-RICE-25")?.quantity
    ).toBe(5);
    expect(merged.draft.customerId).toBe("CUST-01");
    expect(merged.draft.notes).toBe("Deliver Monday");

    // A stale draft ID never wipes a newer draft.
    expect((await state.clearDraftIfId("not-the-draft-id")).cleared).toBe(false);
    expect(await state.getDraft()).not.toBeNull();
    expect((await state.clearDraftIfId(merged.draft.draftId)).cleared).toBe(true);
    expect(await state.getDraft()).toBeNull();

    // Plain clear is safe on an empty draft.
    expect((await state.clearDraft()).cleared).toBe(false);
  });

  it("derives the order ID from the draft, so a retried submit can never create a second order", async () => {
    const draft = { draftId: "123e4567-e89b-12d3-a456-426614174000", createdAt: Date.UTC(2026, 11, 6) };
    expect(draftOrderId(draft)).toBe("ORD-2026-D123E4567");
    expect(draftOrderId(draft)).toBe(draftOrderId({ ...draft }));
    expect(draftOrderId({ ...draft, draftId: "99999999-e89b-12d3-a456-426614174000" })).not.toBe(
      draftOrderId(draft)
    );
  });

  it("allows exactly 20 writes per minute even when 30 calls arrive truly at the same time", async () => {
    const u = freshUser();
    const state = getUserState(env, u);

    const results = await Promise.all(
      Array.from({ length: 30 }, () => state.checkRateLimit())
    );

    const allowed = results.filter((r) => r.allowed);
    const blocked = results.filter((r) => !r.allowed);
    expect(allowed).toHaveLength(WRITE_LIMIT_PER_MINUTE);
    expect(blocked).toHaveLength(10);
    for (const r of blocked) {
      if (r.allowed) continue;
      expect(r.retryAfterSeconds).toBeGreaterThanOrEqual(1);
      expect(r.retryAfterSeconds).toBeLessThanOrEqual(60);
      expect(r.limit).toBe(WRITE_LIMIT_PER_MINUTE);
    }
  });

  it("refills the limit as the window moves on, and one user's limit never affects another", async () => {
    const u = freshUser();
    const v = freshUser();
    const state = getUserState(env, u);
    const t0 = 1_800_000_000_000;

    for (let i = 0; i < WRITE_LIMIT_PER_MINUTE; i++) {
      expect((await state.checkRateLimit(20, RATE_WINDOW_MS, t0)).allowed).toBe(true);
    }
    const over = await state.checkRateLimit(20, RATE_WINDOW_MS, t0 + 1000);
    expect(over.allowed).toBe(false);
    if (!over.allowed) expect(over.retryAfterSeconds).toBe(59);

    expect(
      (await state.checkRateLimit(20, RATE_WINDOW_MS, t0 + RATE_WINDOW_MS + 1)).allowed
    ).toBe(true);

    expect((await getUserState(env, v).checkRateLimit()).allowed).toBe(true);
  });

  it("returns a recoverable RATE_LIMITED error the model can act on", async () => {
    const u = freshUser();
    for (let i = 0; i < WRITE_LIMIT_PER_MINUTE; i++) {
      expect(await enforceWriteLimit(env, u, "create_order")).toBeNull();
    }
    const limited = await enforceWriteLimit(env, u, "create_order");

    expect(limited).not.toBeNull();
    expect(limited?.isError).toBe(true);
    const text = limited?.content[0].text ?? "";
    expect(text).toContain("RATE_LIMITED");
    expect(text).toMatch(/Wait \d+ second/);
    expect(text).toContain("Retrying sooner will not work");
    expect(limited?.structuredContent.error).toBe("RATE_LIMITED");
  });

  it("clears a draft left untouched for 24 hours with its alarm logic, and keeps a fresh one", async () => {
    const u = freshUser();
    const state = getUserState(env, u);
    const t0 = 1_800_000_000_000;

    await state.addItem(item("SKU-TEA-01", 1), { customerId: "CUST-02" }, t0);

    expect(await state.expireStaleDraft(t0 + DRAFT_TTL_MS - 1000)).toBe(false);
    expect(await state.getDraft()).not.toBeNull();

    expect(await state.expireStaleDraft(t0 + DRAFT_TTL_MS)).toBe(true);
    expect(await state.getDraft()).toBeNull();
  });

  it("keeps Durable Object names out of tool input: the only idFromName call uses the verified TenantContext", () => {
    const bindings = env as unknown as Record<string, string>;
    const clientSrc = bindings.TEST_USER_STATE_CLIENT_SRC;
    const serverSrc = bindings.TEST_SERVER_SRC;

    expect(clientSrc).toContain("tenantObjectName(ctx)");
    expect(serverSrc).not.toContain("idFromName(");
    expect(serverSrc).not.toContain("USER_STATE.get(");
  });
});
