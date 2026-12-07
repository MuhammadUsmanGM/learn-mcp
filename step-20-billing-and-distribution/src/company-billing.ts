import { DurableObject } from "cloudflare:workers";

export type PlanId = "free" | "pro" | "team";
export type SubscriptionStatus = "active" | "past_due" | "canceled";

export interface PlanDefinition {
  id: PlanId;
  name: string;
  monthlyPriceUsd: number;
  monthlyCallLimit: number;
  monthlyReportLimit: number;
}

export const BILLING_PLANS: Record<PlanId, PlanDefinition> = {
  free: {
    id: "free",
    name: "Free",
    monthlyPriceUsd: 0,
    monthlyCallLimit: 50,
    monthlyReportLimit: 2,
  },
  pro: {
    id: "pro",
    name: "Pro",
    monthlyPriceUsd: 29,
    monthlyCallLimit: 1500,
    monthlyReportLimit: 50,
  },
  team: {
    id: "team",
    name: "Team",
    monthlyPriceUsd: 99,
    monthlyCallLimit: 10000,
    monthlyReportLimit: 500,
  },
};

export interface CompanyBillingSnapshot {
  planId: PlanId;
  planName: string;
  status: SubscriptionStatus;
  monthKey: string;
  usedCalls: number;
  limitCalls: number;
  remainingCalls: number;
  usedReports: number;
  limitReports: number;
  lastEventCreatedAt: number;
}

export interface ConsumeCallResult {
  allowed: boolean;
  reason?: "PLAN_CANCELED" | "LIMIT_REACHED";
  snapshot: CompanyBillingSnapshot;
}

function currentMonthKey(): string {
  return new Date().toISOString().slice(0, 7);
}

/**
 * Per-company Durable Object (`org:<orgId>`) that serializes monthly usage
 * counters and stores the company's active plan state so concurrent tool calls
 * can never exceed the monthly limit.
 */
export class CompanyBilling extends DurableObject<Env> {
  private initSchema(): void {
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS billing_state (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        plan_id TEXT NOT NULL DEFAULT 'free',
        status TEXT NOT NULL DEFAULT 'active',
        month_key TEXT NOT NULL,
        used_calls INTEGER NOT NULL DEFAULT 0,
        used_reports INTEGER NOT NULL DEFAULT 0,
        last_event_created_at INTEGER NOT NULL DEFAULT 0
      );
    `);
  }

  private readOrCreateState(): {
    planId: PlanId;
    status: SubscriptionStatus;
    monthKey: string;
    usedCalls: number;
    usedReports: number;
    lastEventCreatedAt: number;
  } {
    this.initSchema();
    const monthKey = currentMonthKey();
    const rows = [
      ...this.ctx.storage.sql.exec<{
        plan_id: string;
        status: string;
        month_key: string;
        used_calls: number;
        used_reports: number;
        last_event_created_at: number;
      }>("SELECT * FROM billing_state WHERE id = 1"),
    ];

    if (rows.length === 0) {
      this.ctx.storage.sql.exec(
        `INSERT INTO billing_state (id, plan_id, status, month_key, used_calls, used_reports, last_event_created_at)
         VALUES (1, 'free', 'active', ?, 0, 0, 0)`,
        monthKey
      );
      return {
        planId: "free",
        status: "active",
        monthKey,
        usedCalls: 0,
        usedReports: 0,
        lastEventCreatedAt: 0,
      };
    }

    const row = rows[0];
    // Reset monthly counters when the calendar month rolls over.
    if (row.month_key !== monthKey) {
      this.ctx.storage.sql.exec(
        `UPDATE billing_state SET month_key = ?, used_calls = 0, used_reports = 0 WHERE id = 1`,
        monthKey
      );
      return {
        planId: (row.plan_id as PlanId) in BILLING_PLANS ? (row.plan_id as PlanId) : "free",
        status: row.status as SubscriptionStatus,
        monthKey,
        usedCalls: 0,
        usedReports: 0,
        lastEventCreatedAt: Number(row.last_event_created_at ?? 0),
      };
    }

    return {
      planId: (row.plan_id as PlanId) in BILLING_PLANS ? (row.plan_id as PlanId) : "free",
      status: row.status as SubscriptionStatus,
      monthKey: row.month_key,
      usedCalls: Number(row.used_calls ?? 0),
      usedReports: Number(row.used_reports ?? 0),
      lastEventCreatedAt: Number(row.last_event_created_at ?? 0),
    };
  }

  private toSnapshot(state: ReturnType<CompanyBilling["readOrCreateState"]>): CompanyBillingSnapshot {
    const plan = BILLING_PLANS[state.planId] ?? BILLING_PLANS.free;
    const limitCalls = state.status === "canceled" ? 0 : plan.monthlyCallLimit;
    const limitReports = state.status === "canceled" ? 0 : plan.monthlyReportLimit;
    return {
      planId: plan.id,
      planName: plan.name,
      status: state.status,
      monthKey: state.monthKey,
      usedCalls: state.usedCalls,
      limitCalls,
      remainingCalls: Math.max(0, limitCalls - state.usedCalls),
      usedReports: state.usedReports,
      limitReports,
      lastEventCreatedAt: state.lastEventCreatedAt,
    };
  }

  getUsageSnapshot(): CompanyBillingSnapshot {
    return this.toSnapshot(this.readOrCreateState());
  }

  checkAndConsumeCall(cost = 1, isReport = false): ConsumeCallResult {
    const state = this.readOrCreateState();
    const plan = BILLING_PLANS[state.planId] ?? BILLING_PLANS.free;

    if (state.status === "canceled") {
      return {
        allowed: false,
        reason: "PLAN_CANCELED",
        snapshot: this.toSnapshot(state),
      };
    }

    if (state.usedCalls + cost > plan.monthlyCallLimit) {
      return {
        allowed: false,
        reason: "LIMIT_REACHED",
        snapshot: this.toSnapshot(state),
      };
    }

    if (isReport && state.usedReports + 1 > plan.monthlyReportLimit) {
      return {
        allowed: false,
        reason: "LIMIT_REACHED",
        snapshot: this.toSnapshot(state),
      };
    }

    const nextCalls = state.usedCalls + cost;
    const nextReports = isReport ? state.usedReports + 1 : state.usedReports;
    this.ctx.storage.sql.exec(
      `UPDATE billing_state SET used_calls = ?, used_reports = ? WHERE id = 1`,
      nextCalls,
      nextReports
    );

    return {
      allowed: true,
      snapshot: this.toSnapshot({
        ...state,
        usedCalls: nextCalls,
        usedReports: nextReports,
      }),
    };
  }

  applyPlanEvent(input: {
    planId: PlanId;
    status: SubscriptionStatus;
    eventCreatedAt: number;
  }): { applied: boolean; reason?: string; snapshot: CompanyBillingSnapshot } {
    const state = this.readOrCreateState();
    if (input.eventCreatedAt < state.lastEventCreatedAt) {
      return {
        applied: false,
        reason: "stale_event",
        snapshot: this.toSnapshot(state),
      };
    }

    const nextPlanId = input.planId in BILLING_PLANS ? input.planId : "free";
    this.ctx.storage.sql.exec(
      `UPDATE billing_state SET plan_id = ?, status = ?, last_event_created_at = ? WHERE id = 1`,
      nextPlanId,
      input.status,
      input.eventCreatedAt
    );

    return {
      applied: true,
      snapshot: this.toSnapshot({
        ...state,
        planId: nextPlanId,
        status: input.status,
        lastEventCreatedAt: input.eventCreatedAt,
      }),
    };
  }

  /**
   * Used by tests and admin tooling to seed usage counters cleanly.
   */
  setUsageForTest(usedCalls: number, usedReports = 0): CompanyBillingSnapshot {
    const state = this.readOrCreateState();
    this.ctx.storage.sql.exec(
      `UPDATE billing_state SET used_calls = ?, used_reports = ? WHERE id = 1`,
      usedCalls,
      usedReports
    );
    return this.toSnapshot({ ...state, usedCalls, usedReports });
  }
}
