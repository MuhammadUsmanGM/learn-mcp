-- Migration 0004: Server-side Stripe Checkout session & webhook event ledger in D1
-- Guarantees webhook session -> org_id lookup and event deduplication work cleanly
-- alongside Neon forced RLS without trusting client metadata.

CREATE TABLE IF NOT EXISTS billing_checkout_sessions (
  session_id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  plan_id TEXT NOT NULL,
  created_by_user_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TABLE IF NOT EXISTS billing_webhook_events (
  event_id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  event_created_at INTEGER NOT NULL,
  processed_at INTEGER NOT NULL DEFAULT (unixepoch())
);
