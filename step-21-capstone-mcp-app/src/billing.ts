import { z } from "zod";
import {
  BILLING_PLANS,
  type CompanyBilling,
  type CompanyBillingSnapshot,
  type ConsumeCallResult,
  type PlanId,
  type SubscriptionStatus,
} from "./company-billing";
import { type TenantContext, tenantCompanyObjectName } from "./tenant";

export const UpgradePlanInputSchema = z.object({
  planId: z
    .enum(["pro", "team"])
    .describe("Target paid plan to upgrade to: 'pro' ($29/mo) or 'team' ($99/mo)."),
});

export type UpgradePlanInput = z.infer<typeof UpgradePlanInputSchema>;

export function getCompanyBillingStub(
  env: Env,
  ctx: Pick<TenantContext, "orgId">
): DurableObjectStub<CompanyBilling> {
  const id = env.COMPANY_BILLING.idFromName(tenantCompanyObjectName(ctx));
  return env.COMPANY_BILLING.get(id);
}

export function isChatGptDirectoryListing(env: Env): boolean {
  return (
    (env as unknown as Record<string, string | undefined>).CHATGPT_DIRECTORY_LISTING ===
    "true"
  );
}

export async function consumeCompanyQuota(
  env: Env,
  ctx: Pick<TenantContext, "orgId">,
  cost = 1,
  isReport = false
): Promise<ConsumeCallResult> {
  return getCompanyBillingStub(env, ctx).checkAndConsumeCall(cost, isReport);
}

export async function getCompanyUsageSnapshot(
  env: Env,
  ctx: Pick<TenantContext, "orgId">
): Promise<CompanyBillingSnapshot> {
  return getCompanyBillingStub(env, ctx).getUsageSnapshot();
}

/**
 * Run-time plan check for queued background jobs (Workflows / Queues).
 * If the company's plan was canceled while work was queued, the job stops
 * instead of finishing on a plan the company no longer has.
 */
export async function assertCompanyPlanActive(
  env: Env,
  ctx: Pick<TenantContext, "orgId">
): Promise<{ active: true } | { active: false; reason: string }> {
  const snap = await getCompanyUsageSnapshot(env, ctx);
  if (snap.status === "canceled") {
    return {
      active: false,
      reason: "Plan canceled; background job stopped at run-time check.",
    };
  }
  return { active: true };
}

export interface CreateCheckoutResult {
  ok: true;
  sessionId: string;
  checkoutUrl: string;
  planId: PlanId;
}

/**
 * Creates a Stripe Checkout session in test mode for the signed-in company.
 * Only an owner or admin may upgrade the company; members are refused.
 */
export async function createCheckoutSessionForOrg(
  env: Env,
  ctx: TenantContext,
  planId: "pro" | "team",
  baseURL: string
): Promise<CreateCheckoutResult | { ok: false; error: string }> {
  if (ctx.role !== "admin") {
    return {
      ok: false,
      error: "FORBIDDEN: Only a company owner or admin can upgrade the billing plan.",
    };
  }

  const plan = BILLING_PLANS[planId];
  const stripeKey = (env as unknown as Record<string, string | undefined>)
    .STRIPE_SECRET_KEY;

  let sessionId = `cs_test_${crypto.randomUUID().replace(/-/g, "")}`;
  let checkoutUrl = `${baseURL}/billing/test-checkout?session_id=${encodeURIComponent(sessionId)}&plan=${planId}`;

  if (stripeKey && stripeKey.startsWith("sk_test_") && !stripeKey.includes("placeholder")) {
    const params = new URLSearchParams({
      mode: "subscription",
      success_url: `${baseURL}/billing/success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${baseURL}/billing/cancel`,
      "line_items[0][price_data][currency]": "usd",
      "line_items[0][price_data][product_data][name]": `Stockroom ${plan.name} Plan`,
      "line_items[0][price_data][unit_amount]": String(plan.monthlyPriceUsd * 100),
      "line_items[0][price_data][recurring][interval]": "month",
      "line_items[0][quantity]": "1",
    });

    const res = await fetch("https://api.stripe.com/v1/checkout/sessions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${stripeKey}`,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: params.toString(),
    });

    if (res.ok) {
      const data = (await res.json()) as { id?: string; url?: string };
      if (data.id && data.url) {
        sessionId = data.id;
        checkoutUrl = data.url;
      }
    }
  }

  await env.AUTH_DB.prepare(
    `INSERT INTO billing_checkout_sessions (session_id, org_id, plan_id, created_by_user_id, status)
     VALUES (?, ?, ?, ?, 'open')`
  )
    .bind(sessionId, ctx.orgId, planId, ctx.userId)
    .run();

  return {
    ok: true,
    sessionId,
    checkoutUrl,
    planId,
  };
}

function timingSafeHexEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export async function signStripePayloadForTest(
  payload: string,
  secret: string,
  timestamp = Math.floor(Date.now() / 1000)
): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sigBuf = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`${timestamp}.${payload}`)
  );
  const hex = [...new Uint8Array(sigBuf)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `t=${timestamp},v1=${hex}`;
}

export async function verifyStripeSignature(
  payload: string,
  header: string | null,
  secret: string | undefined
): Promise<boolean> {
  if (!header || !secret) return false;
  const parts = Object.fromEntries(
    header.split(",").map((kv) => {
      const idx = kv.indexOf("=");
      return idx === -1 ? [kv.trim(), ""] : [kv.slice(0, idx).trim(), kv.slice(idx + 1).trim()];
    })
  );
  const ts = parts.t;
  const v1 = parts.v1;
  if (!ts || !v1) return false;

  const expected = await signStripePayloadForTest(payload, secret, Number(ts));
  const expectedV1 = expected.split("v1=")[1] ?? "";
  return timingSafeHexEqual(v1, expectedV1);
}

export interface StripeWebhookEvent {
  id: string;
  type: string;
  created: number;
  data: {
    object: {
      id?: string;
      status?: string;
      metadata?: Record<string, string>;
    };
  };
}

export async function handleStripeWebhook(
  env: Env,
  rawBody: string,
  signatureHeader: string | null
): Promise<{ status: number; body: Record<string, unknown> }> {
  const webhookSecret = (env as unknown as Record<string, string | undefined>)
    .STRIPE_WEBHOOK_SECRET;
  const valid = await verifyStripeSignature(rawBody, signatureHeader, webhookSecret);
  if (!valid) {
    return { status: 400, body: { ok: false, error: "Invalid Stripe signature" } };
  }

  let event: StripeWebhookEvent;
  try {
    event = JSON.parse(rawBody) as StripeWebhookEvent;
  } catch {
    return { status: 400, body: { ok: false, error: "Invalid JSON payload" } };
  }

  if (!event.id || !event.type || typeof event.created !== "number") {
    return { status: 400, body: { ok: false, error: "Malformed Stripe event" } };
  }

  // Idempotency check: process each Stripe event ID once.
  const existing = await env.AUTH_DB.prepare(
    `SELECT event_id FROM billing_webhook_events WHERE event_id = ? LIMIT 1`
  )
    .bind(event.id)
    .first<{ event_id: string }>();

  if (existing) {
    return { status: 200, body: { ok: true, deduplicated: true, eventId: event.id } };
  }

  const sessionId = event.data?.object?.id;
  if (!sessionId) {
    return { status: 200, body: { ok: true, ignored: "no_object_id" } };
  }

  // Look up the company strictly from the server-stored Checkout session record,
  // NEVER from event.data.object.metadata.
  const stored = await env.AUTH_DB.prepare(
    `SELECT org_id, plan_id FROM billing_checkout_sessions WHERE session_id = ? LIMIT 1`
  )
    .bind(sessionId)
    .first<{ org_id: string; plan_id: string }>();

  if (!stored) {
    return { status: 200, body: { ok: true, ignored: "unknown_session" } };
  }

  await env.AUTH_DB.prepare(
    `INSERT OR IGNORE INTO billing_webhook_events (event_id, event_type, event_created_at)
     VALUES (?, ?, ?)`
  )
    .bind(event.id, event.type, event.created)
    .run();

  let targetPlan: PlanId =
    stored.plan_id in BILLING_PLANS ? (stored.plan_id as PlanId) : "free";
  let targetStatus: SubscriptionStatus = "active";

  if (event.type === "customer.subscription.deleted") {
    targetPlan = "free";
    targetStatus = "canceled";
  } else if (event.type === "invoice.payment_failed") {
    targetStatus = "past_due";
  }

  const applyResult = await getCompanyBillingStub(env, {
    orgId: stored.org_id,
  }).applyPlanEvent({
    planId: targetPlan,
    status: targetStatus,
    eventCreatedAt: event.created,
  });

  if (applyResult.applied) {
    await env.AUTH_DB.prepare(
      `UPDATE billing_checkout_sessions SET status = ? WHERE session_id = ?`
    )
      .bind(targetStatus === "canceled" ? "canceled" : "complete", sessionId)
      .run();
  }

  return {
    status: 200,
    body: {
      ok: true,
      orgId: stored.org_id,
      applied: applyResult.applied,
      reason: applyResult.reason ?? null,
      planId: applyResult.snapshot.planId,
      subscriptionStatus: applyResult.snapshot.status,
    },
  };
}
