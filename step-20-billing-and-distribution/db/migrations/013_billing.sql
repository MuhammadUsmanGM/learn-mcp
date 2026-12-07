-- Migration 013: Plans, Company Subscriptions, Stripe Checkout Sessions & Webhook Events
-- Enforces forced RLS on tenant-owned billing tables and provides one narrow
-- lookup function for webhook session -> org_id resolution.

CREATE TABLE IF NOT EXISTS public.billing_plans (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  monthly_price_usd INTEGER NOT NULL,
  monthly_call_limit INTEGER NOT NULL,
  monthly_report_limit INTEGER NOT NULL,
  stripe_price_id TEXT
);

INSERT INTO public.billing_plans (id, name, monthly_price_usd, monthly_call_limit, monthly_report_limit, stripe_price_id)
VALUES
  ('free', 'Free', 0, 50, 2, NULL),
  ('pro', 'Pro', 29, 1500, 50, 'price_stockroom_pro_test'),
  ('team', 'Team', 99, 10000, 500, 'price_stockroom_team_test')
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.company_subscriptions (
  org_id TEXT PRIMARY KEY,
  plan_id TEXT NOT NULL REFERENCES public.billing_plans(id),
  status TEXT NOT NULL DEFAULT 'active',
  stripe_customer_id TEXT,
  stripe_subscription_id TEXT,
  last_event_created_at BIGINT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.company_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_subscriptions FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS company_subscriptions_tenant_isolation ON public.company_subscriptions;
CREATE POLICY company_subscriptions_tenant_isolation
  ON public.company_subscriptions
  FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

CREATE TABLE IF NOT EXISTS public.stripe_checkout_sessions (
  session_id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL,
  plan_id TEXT NOT NULL REFERENCES public.billing_plans(id),
  created_by_user_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.stripe_checkout_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stripe_checkout_sessions FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS stripe_checkout_sessions_tenant_isolation ON public.stripe_checkout_sessions;
CREATE POLICY stripe_checkout_sessions_tenant_isolation
  ON public.stripe_checkout_sessions
  FOR ALL
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

CREATE TABLE IF NOT EXISTS public.stripe_webhook_events (
  event_id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  event_created_at BIGINT NOT NULL,
  processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Narrow webhook lookup: returns only the org_id and plan_id recorded when the
-- Checkout session was created on the server (never trusts client metadata).
CREATE OR REPLACE FUNCTION public.lookup_checkout_org(p_session_id TEXT)
RETURNS TABLE (org_id TEXT, plan_id TEXT)
LANGUAGE sql
SECURITY DEFINER
AS $$
  SELECT s.org_id, s.plan_id
  FROM public.stripe_checkout_sessions s
  WHERE s.session_id = p_session_id
  LIMIT 1;
$$;

GRANT SELECT ON public.billing_plans TO stockroom_connector;
GRANT SELECT, INSERT, UPDATE ON public.company_subscriptions TO stockroom_connector;
GRANT SELECT, INSERT, UPDATE ON public.stripe_checkout_sessions TO stockroom_connector;
GRANT EXECUTE ON FUNCTION public.lookup_checkout_org(TEXT) TO stockroom_connector;
