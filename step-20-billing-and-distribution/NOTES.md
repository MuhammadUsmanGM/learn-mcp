Live URL: https://learn-mcp-step-20.q19071251.workers.dev/mcp

## What I Built

- Copied `step-19-generative-ui-dashboard/` into `step-20-billing-and-distribution/`, updated all identifiers to `learn-mcp-step-20`, set `compatibility_date` to `2026-12-07`, and provisioned fresh Step 20 resources:
  - **Neon branch:** `step-20` (`br-damp-voice-bd8xfwow` on `learn-mcp-shared`, parent `step-19` `br-tiny-water-bdm3j8cc`, expiration `Never`, compute `ep-quiet-water-bd1525l2`)
  - **D1:** `learn-mcp-step-20-auth` (`a099be9a-7a1b-4101-bc31-60750317e40e`) with migrations `0001_better_auth.sql` through `0004_billing.sql` applied locally and remotely (freed slot by removing unused `learn-mcp-step-18-auth-staging`)
  - **KV:** `learn-mcp-step-20-settings` (`1804e703b1b54d1c900e961938d6348a`)
  - **Queues:** `learn-mcp-step-20-order-imports` (+ DLQ) and `learn-mcp-step-20-events` (+ DLQ)
  - **Workflow:** `learn-mcp-step-20-sales-report`
  - **Durable Objects:** `UserState` (`org:<orgId>:user:<userId>`) and `CompanyBilling` (`org:<orgId>` via `tenantCompanyObjectName` in `src/tenant.ts`)
  - **Hyperdrive:** Reused `df62d9d12d8246bf87dadd916717ec15` (`DB`) and `cdc88b7f4b8d4a25ae321022a2ce5fed` (`DB_DEDICATED`) due to the 10-Hyperdrive free-tier limit.
- Implemented per-company plans (`free`: 50 calls/mo, `pro`: 1,500 calls/mo @ \$29/mo, `team`: 10,000 calls/mo @ \$99/mo), test-mode Stripe Checkout (`createCheckoutSessionForOrg`), and signed webhook handling (`POST /webhooks/stripe` in [src/index.ts](./src/index.ts) and [src/billing.ts](./src/billing.ts)):
  - Verifies `Stripe-Signature` HMAC-SHA256.
  - Resolves `org_id` strictly from server-stored `billing_checkout_sessions` (never client `metadata`).
  - Deduplicates by `event.id` (`billing_webhook_events`) and ignores out-of-order events older than `last_event_created_at`.
  - Enforces monthly quotas atomically in `CompanyBilling` ([src/company-billing.ts](./src/company-billing.ts)) on metered tool calls (`get_sales_kpis`, `list_orders`, `get_sales_summary`, `start_sales_report`) and checks active plan status at run time (`assertCompanyPlanActive`).
- Added `get_my_plan` (`ui://stockroom/plan-card.html`, [widgets/plan-card.tsx](./widgets/plan-card.tsx)) and `upgrade_plan` (URL-mode elicitation with sealed `requestState` and link fallback, plus `CHATGPT_DIRECTORY_LISTING` compliance switch).
- Created [DISTRIBUTION.md](./DISTRIBUTION.md) with Claude Connectors Directory & ChatGPT Plugin Directory checklists, Privacy Policy & Terms drafts, and reviewer test account plan.
- Added [test/billing/billing.spec.ts](./test/billing/billing.spec.ts) and [../.github/workflows/step-20-ci.yml](../.github/workflows/step-20-ci.yml).

## Verification

- `npm run check:arch`: PASSED (all 5 boundary rules satisfied).
- `npm run typecheck`: PASSED (`wrangler types && tsc`, 0 errors).
- `npm test`: PASSED (13 test files, 56/56 tests passed in the Workers runtime, including all 5 billing security & concurrency tests in `test/billing/billing.spec.ts`).
- `npm run eval:retrieval`: PASSED (`10/10` policy top-3, `2/2` abstentions, `3/3` hybrid product-code top-1, `2/2` product-meaning).
- `npm run eval:dashboard`: PASSED (`20/20` intent prompts mapped to registered tools & widgets).
- `npm run evals`: PASSED (`30/30` offline prompt-to-tool validation).
- Cross-client testing in **Claude** (`claude.png`, `claude-2.png`) and **ChatGPT** (`chatgpt.png`, `chatgpt-2.png`, `chatgpt-3.png`, `chatgpt-4.png`): verified `get_my_plan` (`Stockroom Plan: Free`, `1/50` monthly tool calls), `get_sales_kpis` (`Sales & Operations KPIs`), and `upgrade_plan` (external Stripe Checkout link via URL-mode elicitation, keeping plan on Free until webhook confirmation) on `https://learn-mcp-step-20.q19071251.workers.dev/mcp`.

## In My Words

Stockroom can now be sold as a multi-tenant product. Each customer company has its own monthly plan and usage counter enforced on the server, upgrades open Stripe Checkout outside the chat, and the connector has a privacy policy, terms, and directory checklist ready for Claude and ChatGPT.

## Reflection

- **What I learned:** how to meter per-company usage in a Durable Object named from the company ID, enforce plan limits on every tool call, verify Stripe webhooks idempotently without trusting client metadata, and prepare directory submissions for Claude and ChatGPT.
- **What was hard and how I got past it:** Stopping billing races and spoofed webhooks, so I moved monthly counters into the single-threaded `CompanyBilling` Durable Object, resolved the company strictly from the server-stored Checkout session ID, and wrote 5 attack tests (`billing.spec.ts`) to prove it.
- **What I will learn next on my own:** how to wire up live Stripe Customer Portal self-serve cancellations, host `/privacy` and `/terms` on a custom domain, and submit a connector through Anthropic's and OpenAI's directory reviews.
