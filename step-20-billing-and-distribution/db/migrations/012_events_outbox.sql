-- Migration 012: Transactional event outbox, subscriptions, and monthly threshold tracking under forced RLS

ALTER TABLE public.company_settings
  ADD COLUMN IF NOT EXISTS monthly_sales_threshold_pkr NUMERIC(14, 2) NOT NULL DEFAULT 500000;

CREATE TABLE IF NOT EXISTS public.event_outbox (
  org_id TEXT NOT NULL,
  event_id TEXT NOT NULL,
  event_type TEXT NOT NULL CHECK (event_type IN ('order.created', 'sales.threshold_reached')),
  payload JSONB NOT NULL,
  tenant_envelope JSONB NOT NULL,
  published_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (org_id, event_id)
);

CREATE INDEX IF NOT EXISTS idx_event_outbox_org_created
  ON public.event_outbox (org_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.event_subscriptions (
  org_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  event_type TEXT NOT NULL CHECK (event_type IN ('order.created', 'sales.threshold_reached', '*')),
  delivery_mode TEXT NOT NULL CHECK (delivery_mode IN ('poll', 'push', 'webhook')),
  webhook_url TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (org_id, user_id, event_type)
);

CREATE TABLE IF NOT EXISTS public.monthly_threshold_alerts (
  org_id TEXT NOT NULL,
  month_key TEXT NOT NULL,
  threshold_pkr NUMERIC(14, 2) NOT NULL,
  total_pkr NUMERIC(14, 2) NOT NULL,
  event_id TEXT NOT NULL,
  sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (org_id, month_key)
);

ALTER TABLE public.event_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.event_outbox FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_event_outbox ON public.event_outbox;
CREATE POLICY tenant_isolation_event_outbox ON public.event_outbox
  FOR ALL USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE public.event_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.event_subscriptions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_event_subscriptions ON public.event_subscriptions;
CREATE POLICY tenant_isolation_event_subscriptions ON public.event_subscriptions
  FOR ALL USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE public.monthly_threshold_alerts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.monthly_threshold_alerts FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_monthly_threshold_alerts ON public.monthly_threshold_alerts;
CREATE POLICY tenant_isolation_monthly_threshold_alerts ON public.monthly_threshold_alerts
  FOR ALL USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT, UPDATE, DELETE
  ON public.event_outbox, public.event_subscriptions, public.monthly_threshold_alerts
  TO stockroom_connector;
REVOKE TRUNCATE
  ON public.event_outbox, public.event_subscriptions, public.monthly_threshold_alerts
  FROM PUBLIC, stockroom_connector, CURRENT_USER;
