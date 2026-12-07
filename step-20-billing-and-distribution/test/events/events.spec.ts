import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { validateWebhookUrl } from "../../src/events";
import { getUserState } from "../../src/user-state-client";

interface TestBindings {
  TEST_RLS_SQL: string;
  TEST_EVENTS_SRC: string;
}

describe("Step 15 — MCP Events, Transactional Outbox, Deduplication & Tenant Isolation", () => {
  it("validates webhook URLs (https only, no private/local/loopback hosts)", () => {
    expect(validateWebhookUrl("https://hooks.stockroom.example/events").ok).toBe(true);
    expect(validateWebhookUrl("http://hooks.stockroom.example/events").ok).toBe(false);
    expect(validateWebhookUrl("https://localhost/hook").ok).toBe(false);
    expect(validateWebhookUrl("https://127.0.0.1/hook").ok).toBe(false);
    expect(validateWebhookUrl("https://10.0.0.5/hook").ok).toBe(false);
    expect(validateWebhookUrl("https://192.168.1.10/hook").ok).toBe(false);
    expect(validateWebhookUrl("https://169.254.169.254/latest").ok).toBe(false);
    expect(validateWebhookUrl("https://service.internal/hook").ok).toBe(false);
  });

  it("deduplicates repeated event deliveries by eventId and isolates events per company", async () => {
    const stubA = getUserState(env, { orgId: "org_evt_A", userId: "usr_1" });
    const stubB = getUserState(env, { orgId: "org_evt_B", userId: "usr_1" });

    await stubA.setEventSubscription({
      eventType: "order.created",
      deliveryMode: "poll",
      webhookUrl: null,
      updatedAt: "2026-12-07T00:00:00Z",
    });

    const first = await stubA.recordDeliveredEvent({
      eventId: "evt_dup_001",
      eventType: "order.created",
      orgId: "org_evt_A",
      occurredAt: "2026-12-07T00:01:00Z",
      payload: {
        eventId: "evt_dup_001",
        orderId: "ORD-1",
        totalPkr: 17000,
        customerName: "Karachi Foods",
      },
    });
    expect(first).toEqual({ deduplicated: false });

    // Duplicate delivery of the same eventId must be ignored
    const second = await stubA.recordDeliveredEvent({
      eventId: "evt_dup_001",
      eventType: "order.created",
      orgId: "org_evt_A",
      occurredAt: "2026-12-07T00:01:00Z",
      payload: {
        eventId: "evt_dup_001",
        orderId: "ORD-1",
        totalPkr: 17000,
        customerName: "Karachi Foods",
      },
    });
    expect(second).toEqual({ deduplicated: true });

    const eventsA = await stubA.listUserEvents(10);
    expect(eventsA).toHaveLength(1);
    expect(eventsA[0]).toMatchObject({ eventId: "evt_dup_001" });

    // Company B must never see Company A's events or subscriptions
    const eventsB = await stubB.listUserEvents(10);
    expect(eventsB).toHaveLength(0);
    const subsB = await stubB.getEventSubscriptions();
    expect(subsB).toHaveLength(0);
  });

  it("enforces forced RLS on outbox/subscriptions, single-fire monthly threshold, and manual redirect webhooks", () => {
    const bindings = env as unknown as TestBindings;
    for (const table of [
      "public.event_outbox",
      "public.event_subscriptions",
      "public.monthly_threshold_alerts",
    ]) {
      expect(bindings.TEST_RLS_SQL).toContain(`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY`);
      expect(bindings.TEST_RLS_SQL).toContain(`ALTER TABLE ${table} FORCE ROW LEVEL SECURITY`);
    }
    expect(bindings.TEST_EVENTS_SRC).toContain("ON CONFLICT (org_id, month_key) DO NOTHING");
    expect(bindings.TEST_EVENTS_SRC).toContain('redirect: "manual"');
    expect(bindings.TEST_EVENTS_SRC).toContain("if (sub.org_id !== orgId) continue;");
  });
});
