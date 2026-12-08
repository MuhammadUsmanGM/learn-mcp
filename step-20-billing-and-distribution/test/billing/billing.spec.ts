import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import {
  assertCompanyPlanActive,
  consumeCompanyQuota,
  createCheckoutSessionForOrg,
  getCompanyBillingStub,
  getCompanyUsageSnapshot,
  handleStripeWebhook,
  signStripePayloadForTest,
} from "../../src/billing";
import type { TenantContext } from "../../src/tenant";

function makeCtx(
  orgId: string,
  userId: string,
  role: "admin" | "member" = "admin"
): TenantContext {
  return {
    orgId,
    userId,
    role,
    tier: "shared",
    dbBinding: "DB",
    email: `${userId}@example.com`,
    requestId: `req_${crypto.randomUUID()}`,
  };
}

async function ensureBillingTables() {
  await env.AUTH_DB.prepare(
    `CREATE TABLE IF NOT EXISTS billing_checkout_sessions (
      session_id TEXT PRIMARY KEY,
      org_id TEXT NOT NULL,
      plan_id TEXT NOT NULL,
      created_by_user_id TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open',
      created_at INTEGER NOT NULL DEFAULT (unixepoch())
    )`
  ).run();
  await env.AUTH_DB.prepare(
    `CREATE TABLE IF NOT EXISTS billing_webhook_events (
      event_id TEXT PRIMARY KEY,
      event_type TEXT NOT NULL,
      event_created_at INTEGER NOT NULL,
      processed_at INTEGER NOT NULL DEFAULT (unixepoch())
    )`
  ).run();
}

describe("Step 20 — Billing Security, Idempotency & Quota Concurrency", () => {
  it("refuses an upgrade attempt by a non-admin member", async () => {
    await ensureBillingTables();
    const memberCtx = makeCtx("org_bill_1", "usr_member_1", "member");
    const res = await createCheckoutSessionForOrg(
      env,
      memberCtx,
      "pro",
      "http://localhost:8787"
    );
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).toContain("FORBIDDEN");
    }
  });

  it("cannot change Company B's plan from Company A's Checkout session even when metadata names B", async () => {
    await ensureBillingTables();
    const orgACtx = makeCtx("org_bill_a", "usr_owner_a", "admin");
    const orgBCtx = makeCtx("org_bill_b", "usr_owner_b", "admin");

    const session = await createCheckoutSessionForOrg(
      env,
      orgACtx,
      "pro",
      "http://localhost:8787"
    );
    expect(session.ok).toBe(true);
    if (!session.ok) return;

    const payload = JSON.stringify({
      id: `evt_cross_${crypto.randomUUID()}`,
      type: "checkout.session.completed",
      created: 2000,
      data: {
        object: {
          id: session.sessionId,
          metadata: { org_id: orgBCtx.orgId },
        },
      },
    });
    const secret =
      (env as unknown as Record<string, string | undefined>).STRIPE_WEBHOOK_SECRET ||
      "whsec_test_placeholder_for_local_dev";
    const sig = await signStripePayloadForTest(payload, secret);

    const res = await handleStripeWebhook(env, payload, sig);
    expect(res.status).toBe(200);
    expect(res.body.orgId).toBe(orgACtx.orgId);

    const snapA = await getCompanyUsageSnapshot(env, orgACtx);
    const snapB = await getCompanyUsageSnapshot(env, orgBCtx);
    expect(snapA.planId).toBe("pro");
    expect(snapB.planId).toBe("free");
  });

  it("processes duplicate Stripe event IDs once and ignores older out-of-order events", async () => {
    await ensureBillingTables();
    const orgCtx = makeCtx("org_bill_idem", "usr_admin_idem", "admin");
    const session = await createCheckoutSessionForOrg(
      env,
      orgCtx,
      "team",
      "http://localhost:8787"
    );
    expect(session.ok).toBe(true);
    if (!session.ok) return;

    const secret =
      (env as unknown as Record<string, string | undefined>).STRIPE_WEBHOOK_SECRET ||
      "whsec_test_placeholder_for_local_dev";
    const eventId = `evt_dup_${crypto.randomUUID()}`;
    const newerPayload = JSON.stringify({
      id: eventId,
      type: "checkout.session.completed",
      created: 5000,
      data: { object: { id: session.sessionId } },
    });
    const sig1 = await signStripePayloadForTest(newerPayload, secret);

    const first = await handleStripeWebhook(env, newerPayload, sig1);
    expect(first.status).toBe(200);
    expect(first.body.planId).toBe("team");

    // Duplicate delivery of the exact same event ID is ignored.
    const dup = await handleStripeWebhook(env, newerPayload, sig1);
    expect(dup.status).toBe(200);
    expect(dup.body.deduplicated).toBe(true);

    // Older out-of-order cancellation (created: 4000 < 5000) does not undo Team plan.
    const olderCancelPayload = JSON.stringify({
      id: `evt_old_${crypto.randomUUID()}`,
      type: "customer.subscription.deleted",
      created: 4000,
      data: { object: { id: session.sessionId } },
    });
    const sigOld = await signStripePayloadForTest(olderCancelPayload, secret);
    const oldRes = await handleStripeWebhook(env, olderCancelPayload, sigOld);
    expect(oldRes.status).toBe(200);
    expect(oldRes.body.applied).toBe(false);
    expect(oldRes.body.reason).toBe("stale_event");

    const snap = await getCompanyUsageSnapshot(env, orgCtx);
    expect(snap.planId).toBe("team");
    expect(snap.status).toBe("active");
  });

  it("prevents 20 concurrent calls from exceeding the company's monthly limit", async () => {
    const orgCtx = makeCtx("org_bill_race", "usr_race", "admin");
    const stub = getCompanyBillingStub(env, orgCtx);
    // Free plan limit is 50; seed usage at 45 so only 5 calls remain.
    await stub.setUsageForTest(45, 0);

    const results = await Promise.all(
      Array.from({ length: 20 }, () => consumeCompanyQuota(env, orgCtx, 1, false))
    );

    const allowedCount = results.filter((r) => r.allowed).length;
    const blockedCount = results.filter((r) => !r.allowed).length;
    expect(allowedCount).toBe(5);
    expect(blockedCount).toBe(15);

    const snap = await getCompanyUsageSnapshot(env, orgCtx);
    expect(snap.usedCalls).toBe(50);
    expect(snap.remainingCalls).toBe(0);
  });

  it("stops queued work at run-time check when the company's plan is canceled", async () => {
    const orgCtx = makeCtx("org_bill_cancel", "usr_cancel", "admin");
    const stub = getCompanyBillingStub(env, orgCtx);

    await stub.applyPlanEvent({
      planId: "pro",
      status: "active",
      eventCreatedAt: 1000,
    });
    expect((await assertCompanyPlanActive(env, orgCtx)).active).toBe(true);

    // Subscription is canceled while a background job is queued.
    await stub.applyPlanEvent({
      planId: "free",
      status: "canceled",
      eventCreatedAt: 2000,
    });
    const check = await assertCompanyPlanActive(env, orgCtx);
    expect(check.active).toBe(false);
  });
});
