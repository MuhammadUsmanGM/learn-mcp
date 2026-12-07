import type { Client } from "pg";
import { z } from "zod";
import { forTenant } from "./db";
import { withSpan } from "./observability";
import {
  type TenantContext,
  type TenantEnvelope,
  resolveTenantContext,
} from "./tenant";
import { getUserState } from "./user-state-client";

export const EVENT_QUEUE_NAME = "learn-mcp-step-19-events";
export const EVENT_DLQ_NAME = "learn-mcp-step-19-events-dlq";
export const DEFAULT_MONTHLY_THRESHOLD_PKR = 500_000;

/**
 * Event 1: `order.created`
 * Small, actionable payload carrying IDs, total, and customer display name —
 * never full personal data (no phone, address, or payment notes).
 */
export interface OrderCreatedPayload {
  eventId: string;
  eventType: "order.created";
  occurredAt: string;
  orderId: string;
  orderDate: string;
  totalPkr: number;
  customerName: string;
  suggestedNextTool: "get_sales_summary";
}

/**
 * Event 2: `sales.threshold_reached`
 * Emitted once per calendar month when non-cancelled monthly sales cross the
 * company's configured threshold. Actionable: suggests running `generate_sales_report`.
 */
export interface SalesThresholdReachedPayload {
  eventId: string;
  eventType: "sales.threshold_reached";
  occurredAt: string;
  month: string;
  totalPkr: number;
  thresholdPkr: number;
  suggestedNextTool: "generate_sales_report";
}

export type StockroomEventPayload =
  | OrderCreatedPayload
  | SalesThresholdReachedPayload;

export interface OutboxQueueMessage {
  eventId: string;
  eventType: "order.created" | "sales.threshold_reached";
  payload: StockroomEventPayload;
  tenant: TenantEnvelope;
}

export const SubscribeEventsInputSchema = z.object({
  eventType: z
    .enum(["order.created", "sales.threshold_reached", "*"])
    .default("*")
    .describe("Event type to subscribe to, or '*' for all company sales events."),
  deliveryMode: z
    .enum(["poll", "push", "webhook"])
    .default("poll")
    .describe("Delivery mode: 'poll' (list_recent_events), 'push', or 'webhook' (requires https webhookUrl)."),
  webhookUrl: z
    .string()
    .url()
    .optional()
    .describe("HTTPS webhook endpoint when deliveryMode is 'webhook'. Private/local hosts are rejected."),
});

export const UnsubscribeEventsInputSchema = z.object({
  eventType: z
    .enum(["order.created", "sales.threshold_reached", "*"])
    .default("*")
    .describe("Event type subscription to remove."),
});

export const ListRecentEventsInputSchema = z.object({
  limit: z
    .number()
    .int()
    .min(1)
    .max(50)
    .default(10)
    .describe("Maximum number of recent events to return (1-50, default 10)."),
  eventType: z
    .enum(["order.created", "sales.threshold_reached"])
    .optional()
    .describe("Optional filter by event type."),
});

/**
 * Validates a subscriber webhook URL on the server:
 * - HTTPS only
 * - Rejects localhost, *.local, *.internal, loopback, link-local, and private IP ranges
 */
export function validateWebhookUrl(
  rawUrl: string
): { ok: true; url: string } | { ok: false; error: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { ok: false, error: "Invalid webhook URL." };
  }

  if (parsed.protocol !== "https:") {
    return { ok: false, error: "Webhook URL must use https://." };
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    !host ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  ) {
    return { ok: false, error: "Webhook host cannot be a local or internal address." };
  }

  if (
    host === "::1" ||
    host.startsWith("fc") ||
    host.startsWith("fd") ||
    host.startsWith("fe80:")
  ) {
    return { ok: false, error: "Webhook host cannot be a loopback or private IPv6 address." };
  }

  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4Match) {
    const [a, b] = [Number(ipv4Match[1]), Number(ipv4Match[2])];
    if (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168)
    ) {
      return { ok: false, error: "Webhook host cannot be a private or loopback IPv4 address." };
    }
  }

  return { ok: true, url: parsed.toString() };
}

/**
 * Writes `order.created` (and `sales.threshold_reached` if the monthly target
 * was crossed for the first time this month) into `public.event_outbox` inside
 * the SAME Postgres transaction as the order insert.
 */
export async function writeOrderOutboxEvents(
  client: Client,
  orgId: string,
  tenantEnvelope: TenantEnvelope,
  order: {
    orderId: string;
    orderDate: string;
    totalPkr: number;
    customerName: string;
  }
): Promise<OutboxQueueMessage[]> {
  const occurredAt = new Date().toISOString();
  const orderEventId = `evt_${crypto.randomUUID().slice(0, 12)}`;
  const orderPayload: OrderCreatedPayload = {
    eventId: orderEventId,
    eventType: "order.created",
    occurredAt,
    orderId: order.orderId,
    orderDate: order.orderDate,
    totalPkr: order.totalPkr,
    customerName: order.customerName,
    suggestedNextTool: "get_sales_summary",
  };

  await client.query(
    `INSERT INTO public.event_outbox (org_id, event_id, event_type, payload, tenant_envelope)
     VALUES ($1, $2, 'order.created', $3::jsonb, $4::jsonb)`,
    [orgId, orderEventId, JSON.stringify(orderPayload), JSON.stringify(tenantEnvelope)]
  );

  const messages: OutboxQueueMessage[] = [
    {
      eventId: orderEventId,
      eventType: "order.created",
      payload: orderPayload,
      tenant: tenantEnvelope,
    },
  ];

  // Check monthly sales threshold in the same transaction
  const monthKey = order.orderDate.slice(0, 7);
  const settingsRes = await client.query<{ monthly_sales_threshold_pkr: string }>(
    `SELECT monthly_sales_threshold_pkr
     FROM public.company_settings
     WHERE org_id = $1
     LIMIT 1`,
    [orgId]
  );
  const thresholdPkr = Number(
    settingsRes.rows[0]?.monthly_sales_threshold_pkr ?? DEFAULT_MONTHLY_THRESHOLD_PKR
  );

  const monthRes = await client.query<{ month_total: string }>(
    `SELECT COALESCE(SUM(oi.quantity * oi.unit_price_pkr), 0)::float8 AS month_total
     FROM public.orders o
     JOIN public.order_items oi
       ON oi.org_id = o.org_id AND oi.order_id = o.id
     WHERE o.org_id = $1
       AND o.status <> 'cancelled'
       AND TO_CHAR(DATE_TRUNC('month', o.order_date), 'YYYY-MM') = $2`,
    [orgId, monthKey]
  );
  const monthTotalPkr = Math.round(Number(monthRes.rows[0]?.month_total ?? 0) * 100) / 100;

  if (monthTotalPkr >= thresholdPkr) {
    const thresholdEventId = `evt_${crypto.randomUUID().slice(0, 12)}`;
    const insertAlert = await client.query<{ event_id: string }>(
      `INSERT INTO public.monthly_threshold_alerts (org_id, month_key, threshold_pkr, total_pkr, event_id)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (org_id, month_key) DO NOTHING
       RETURNING event_id`,
      [orgId, monthKey, thresholdPkr, monthTotalPkr, thresholdEventId]
    );

    if (insertAlert.rows.length > 0) {
      const thresholdPayload: SalesThresholdReachedPayload = {
        eventId: thresholdEventId,
        eventType: "sales.threshold_reached",
        occurredAt,
        month: monthKey,
        totalPkr: monthTotalPkr,
        thresholdPkr,
        suggestedNextTool: "generate_sales_report",
      };

      await client.query(
        `INSERT INTO public.event_outbox (org_id, event_id, event_type, payload, tenant_envelope)
         VALUES ($1, $2, 'sales.threshold_reached', $3::jsonb, $4::jsonb)`,
        [
          orgId,
          thresholdEventId,
          JSON.stringify(thresholdPayload),
          JSON.stringify(tenantEnvelope),
        ]
      );

      messages.push({
        eventId: thresholdEventId,
        eventType: "sales.threshold_reached",
        payload: thresholdPayload,
        tenant: tenantEnvelope,
      });
    }
  }

  return messages;
}

export async function publishOutboxEventsToQueue(
  env: Env,
  messages: OutboxQueueMessage[]
): Promise<void> {
  if (!env.EVENTS_QUEUE || messages.length === 0) return;
  await withSpan(
    "queue.publish_events",
    {
      traceId: messages[0].tenant.requestId,
      orgId: messages[0].tenant.orgId,
      attributes: { count: messages.length },
    },
    async () => {
      for (const msg of messages) {
        await env.EVENTS_QUEUE.send(msg);
      }
    }
  );
}

/**
 * Processes one outbox event from `EVENTS_QUEUE`:
 * - Verifies tenant membership in D1
 * - Records delivery in each same-company subscriber's UserState DO (deduplicated by eventId)
 * - Delivers to validated HTTPS webhooks with `redirect: "manual"`
 */
export async function processEventQueueMessage(
  env: Env,
  msg: OutboxQueueMessage
): Promise<{ deliveredTo: number; skippedReason?: string }> {
  const { orgId, userId } = msg.tenant;
  if (!orgId || !userId) {
    return { deliveredTo: 0, skippedReason: "Missing tenant envelope." };
  }

  const liveTenant: TenantContext | null = await resolveTenantContext(
    env.AUTH_DB,
    userId,
    orgId,
    msg.tenant.requestId
  );

  if (!liveTenant) {
    return {
      deliveredTo: 0,
      skippedReason: "Caller is no longer a member of this company.",
    };
  }

  const subscribers = await forTenant(env, liveTenant, async (client) => {
    await client.query(
      `UPDATE public.event_outbox
       SET published_at = COALESCE(published_at, NOW())
       WHERE org_id = $1 AND event_id = $2`,
      [orgId, msg.eventId]
    );

    const subsRes = await client.query<{
      org_id: string;
      user_id: string;
      delivery_mode: string;
      webhook_url: string | null;
    }>(
      `SELECT org_id, user_id, delivery_mode, webhook_url
       FROM public.event_subscriptions
       WHERE org_id = $1 AND (event_type = $2 OR event_type = '*')`,
      [orgId, msg.eventType]
    );
    return subsRes.rows;
  });

  let deliveredTo = 0;
  for (const sub of subscribers) {
    // Defense-in-depth: never cross company boundaries
    if (sub.org_id !== orgId) continue;

    if (env.USER_STATE) {
      const stub = getUserState(env, { orgId, userId: sub.user_id });
      await stub.recordDeliveredEvent({
        eventId: msg.eventId,
        eventType: msg.eventType,
        orgId,
        occurredAt: msg.payload.occurredAt,
        payload: msg.payload as unknown as Record<string, unknown>,
      });
    }

    if (sub.delivery_mode === "webhook" && sub.webhook_url) {
      const checked = validateWebhookUrl(sub.webhook_url);
      if (checked.ok) {
        await fetch(checked.url, {
          method: "POST",
          redirect: "manual",
          headers: {
            "content-type": "application/json",
            "x-stockroom-event-id": msg.eventId,
            "x-stockroom-event-type": msg.eventType,
          },
          body: JSON.stringify(msg.payload),
        }).catch((err) => {
          console.error(`Webhook delivery failed for ${msg.eventId}:`, String(err));
        });
      }
    }

    deliveredTo++;
  }

  return { deliveredTo };
}

export async function handleEventsQueue(
  batch: MessageBatch<OutboxQueueMessage>,
  env: Env
): Promise<void> {
  for (const message of batch.messages) {
    try {
      await processEventQueueMessage(env, message.body);
      message.ack();
    } catch (err) {
      console.error("Events queue processing error:", err);
      message.retry();
    }
  }
}

export async function listRecentEvents(
  client: Client,
  orgId: string,
  limit = 10,
  eventType?: "order.created" | "sales.threshold_reached"
): Promise<StockroomEventPayload[]> {
  const params: unknown[] = [orgId, limit];
  const typeClause = eventType ? "AND event_type = $3" : "";
  if (eventType) params.push(eventType);

  const res = await client.query<{ payload: StockroomEventPayload }>(
    `SELECT payload
     FROM public.event_outbox
     WHERE org_id = $1 ${typeClause}
     ORDER BY created_at DESC
     LIMIT $2`,
    params
  );

  const seen = new Set<string>();
  const events: StockroomEventPayload[] = [];
  for (const row of res.rows) {
    if (row.payload?.eventId && !seen.has(row.payload.eventId)) {
      seen.add(row.payload.eventId);
      events.push(row.payload);
    }
  }
  return events;
}
