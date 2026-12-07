import { DurableObject } from "cloudflare:workers";

export const WRITE_LIMIT_PER_MINUTE = 20;
export const RATE_WINDOW_MS = 60_000;
export const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;
export const MAX_DRAFT_ITEMS = 50;

export interface DraftItem {
  productId: string;
  productName: string;
  unitPricePkr: number;
  quantity: number;
}

export interface Draft {
  draftId: string;
  customerId: string | null;
  notes: string | null;
  items: DraftItem[];
  createdAt: number;
  touchedAt: number;
}

export type RateLimitResult =
  | { allowed: true; remaining: number }
  | { allowed: false; retryAfterSeconds: number; limit: number };

export type AddItemResult =
  | { ok: true; draft: Draft }
  | { ok: false; error: string };

export interface UserEventSubscription {
  eventType: "order.created" | "sales.threshold_reached" | "*";
  deliveryMode: "poll" | "push" | "webhook";
  webhookUrl: string | null;
  updatedAt: string;
}

export interface StoredUserEvent {
  eventId: string;
  eventType: "order.created" | "sales.threshold_reached";
  orgId: string;
  occurredAt: string;
  payload: Record<string, unknown>;
}

/**
 * One UserState object per signed-in user, named org:<orgId>:user:<userId>
 * (see tenantObjectName). It holds a draft order and a sliding-window rate
 * limit. Every method below is synchronous inside the object, so two calls for
 * the same user can never interleave between a read and a write.
 *
 * Keep slow work (Neon, external APIs) OUT of this class: one object handles
 * one user's requests in turn.
 */
export class UserState extends DurableObject {
  // ---- Rate limit ---------------------------------------------------------

  /** Records one write call, or refuses it when the user is over the limit. */
  checkRateLimit(
    limit: number = WRITE_LIMIT_PER_MINUTE,
    windowMs: number = RATE_WINDOW_MS,
    now: number = Date.now()
  ): RateLimitResult {
    const stamps = (this.ctx.storage.kv.get<number[]>("rate") ?? []).filter(
      (t) => now - t < windowMs
    );

    if (stamps.length >= limit) {
      const oldest = Math.min(...stamps);
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((oldest + windowMs - now) / 1000)
      );
      this.ctx.storage.kv.put("rate", stamps);
      return { allowed: false, retryAfterSeconds, limit };
    }

    stamps.push(now);
    this.ctx.storage.kv.put("rate", stamps);
    return { allowed: true, remaining: limit - stamps.length };
  }

  // ---- Draft order --------------------------------------------------------

  getDraft(): Draft | null {
    return this.ctx.storage.kv.get<Draft>("draft") ?? null;
  }

  addItem(
    item: DraftItem,
    options: { customerId?: string; notes?: string } = {},
    now: number = Date.now()
  ): AddItemResult {
    const current = this.getDraft();
    const draft: Draft = current ?? {
      draftId: crypto.randomUUID(),
      customerId: null,
      notes: null,
      items: [],
      createdAt: now,
      touchedAt: now,
    };

    const existing = draft.items.find((i) => i.productId === item.productId);
    if (existing) {
      existing.quantity += item.quantity;
      existing.unitPricePkr = item.unitPricePkr;
      existing.productName = item.productName;
      if (existing.quantity > 10_000) {
        return {
          ok: false,
          error: `Quantity for ${item.productId} would exceed 10,000 units.`,
        };
      }
    } else {
      if (draft.items.length >= MAX_DRAFT_ITEMS) {
        return {
          ok: false,
          error: `A draft can hold at most ${MAX_DRAFT_ITEMS} different products. Submit or clear it first.`,
        };
      }
      draft.items.push({ ...item });
    }

    if (options.customerId) draft.customerId = options.customerId;
    if (options.notes !== undefined) draft.notes = options.notes || null;
    draft.touchedAt = now;

    this.ctx.storage.kv.put("draft", draft);
    this.ctx.storage.setAlarm(now + DRAFT_TTL_MS);
    return { ok: true, draft };
  }

  clearDraft(): { cleared: boolean } {
    const had = this.getDraft() !== null;
    this.ctx.storage.kv.delete("draft");
    return { cleared: had };
  }

  /**
   * Clears the draft only if it is still the one that was submitted, so a
   * newer draft started after a slow submit is never wiped by mistake.
   */
  clearDraftIfId(draftId: string): { cleared: boolean } {
    const draft = this.getDraft();
    if (draft && draft.draftId === draftId) {
      this.ctx.storage.kv.delete("draft");
      return { cleared: true };
    }
    return { cleared: false };
  }

  // ---- Clean-up -----------------------------------------------------------

  /** Clears a draft left untouched for 24 hours. Returns true if it did. */
  expireStaleDraft(now: number = Date.now()): boolean {
    const draft = this.getDraft();
    if (draft && now - draft.touchedAt >= DRAFT_TTL_MS) {
      this.ctx.storage.kv.delete("draft");
      return true;
    }
    if (draft) {
      this.ctx.storage.setAlarm(draft.touchedAt + DRAFT_TTL_MS);
    }
    return false;
  }

  async alarm(): Promise<void> {
    this.expireStaleDraft(Date.now());
  }

  // ---- Event subscriptions & deduplication --------------------------------

  getEventSubscriptions(): UserEventSubscription[] {
    return this.ctx.storage.kv.get<UserEventSubscription[]>("event_subs") ?? [];
  }

  setEventSubscription(sub: UserEventSubscription): UserEventSubscription[] {
    const subs = this.getEventSubscriptions().filter(
      (s) => s.eventType !== sub.eventType
    );
    subs.push(sub);
    this.ctx.storage.kv.put("event_subs", subs);
    return subs;
  }

  removeEventSubscription(
    eventType: "order.created" | "sales.threshold_reached" | "*"
  ): { removed: boolean } {
    const subs = this.getEventSubscriptions();
    const next = subs.filter((s) => s.eventType !== eventType);
    this.ctx.storage.kv.put("event_subs", next);
    return { removed: next.length < subs.length };
  }

  /**
   * Records an event for this user, ignoring duplicates by eventId.
   */
  recordDeliveredEvent(event: StoredUserEvent): { deduplicated: boolean } {
    const seen = this.ctx.storage.kv.get<string[]>("seen_event_ids") ?? [];
    if (seen.includes(event.eventId)) {
      return { deduplicated: true };
    }
    const nextSeen = [...seen, event.eventId].slice(-200);
    this.ctx.storage.kv.put("seen_event_ids", nextSeen);

    const recent = this.ctx.storage.kv.get<StoredUserEvent[]>("recent_events") ?? [];
    const nextRecent = [event, ...recent].slice(0, 50);
    this.ctx.storage.kv.put("recent_events", nextRecent);
    return { deduplicated: false };
  }

  listUserEvents(limit = 20): StoredUserEvent[] {
    const recent = this.ctx.storage.kv.get<StoredUserEvent[]>("recent_events") ?? [];
    return recent.slice(0, Math.max(1, Math.min(limit, 50)));
  }

  hasThresholdSentForMonth(monthKey: string): boolean {
    const sent = this.ctx.storage.kv.get<string[]>("threshold_months") ?? [];
    return sent.includes(monthKey);
  }

  markThresholdSentForMonth(monthKey: string): void {
    const sent = this.ctx.storage.kv.get<string[]>("threshold_months") ?? [];
    if (!sent.includes(monthKey)) {
      this.ctx.storage.kv.put("threshold_months", [...sent, monthKey].slice(-24));
    }
  }
}
