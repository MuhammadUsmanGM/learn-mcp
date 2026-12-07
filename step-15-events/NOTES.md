Live URL: https://learn-mcp-step-15.q19071251.workers.dev/mcp

## What I Built

- Copied `step-14-tasks/` into `step-15-events/`, updated all identifiers to `learn-mcp-step-15`, and provisioned dedicated Step 15 resources:
  - Neon `step-15` branches (expiration `Never`): shared (`learn-mcp-shared`, `br-rough-unit-bd6i8gap`, new free Neon project so `step-06`–`step-14` stay live) and dedicated (`learn-mcp-02`, `br-dry-butterfly-beoq4qp9`)
  - D1 `learn-mcp-step-15-auth` (`22275565-cd90-441d-84b0-e5bbf7220d4c`)
  - KV `learn-mcp-step-15-settings` (`187e71b5500d4f93bc715e2c41daae09`)
  - Hyperdrive (`--caching-disabled=true`): `DB` (`df62d9d12d8246bf87dadd916717ec15`) and `DB_DEDICATED` (`cdc88b7f4b8d4a25ae321022a2ce5fed`)
  - Queues: `learn-mcp-step-15-order-imports` (+ DLQ) and `learn-mcp-step-15-events` (+ DLQ)
  - Workflow: `learn-mcp-step-15-sales-report`
- Applied Migration `012_events_outbox.sql` (`public.event_outbox`, `public.event_subscriptions`, `public.monthly_threshold_alerts`, `company_settings.monthly_sales_threshold_pkr`) with forced RLS (`USING` + `WITH CHECK`) and `REVOKE TRUNCATE`.
- Implemented two domain events in `src/events.ts`:
  - `order.created`: small actionable payload (`eventId`, `orderId`, `orderDate`, `totalPkr`, `customerName`, `suggestedNextTool: "get_sales_summary"`) — never full personal data.
  - `sales.threshold_reached`: emitted once per calendar month (`ON CONFLICT (org_id, month_key) DO NOTHING`) when non-cancelled monthly sales cross `monthly_sales_threshold_pkr`, suggesting `generate_sales_report`.
- Implemented the **transactional outbox** in `create_order`: outbox rows are inserted inside the same Postgres transaction as the order and published to `EVENTS_QUEUE` only after commit, so rolled-back orders never emit events and slow webhooks never block `create_order`.
- Added `subscribe_events` (with strict HTTPS, non-private/non-local `validateWebhookUrl`, and `redirect: "manual"` delivery), `unsubscribe_events`, and the `list_recent_events` fallback tool.

## Subscriptions & State Trade-off

- I kept per-user subscriptions, delivered event ring buffers (deduplicated by `eventId`), and per-user state in each user's **`UserState` Durable Object** (`org:<orgId>:user:<userId>`), paired with company-scoped `public.event_subscriptions` and `public.monthly_threshold_alerts` tables in Neon under forced RLS.
- **Trade-off:** Per-user `UserState` keeps each user's object single-writer and isolated, while `public.event_subscriptions` + `public.monthly_threshold_alerts` in Neon let the queue consumer fan out company-wide events (`sales.threshold_reached`) to all subscribed members in the same `org_id` without a single hot company-wide Durable Object bottleneck.

## Client Support Status

- **Claude (claude.ai / Claude Desktop):** Does not yet support the MCP Events (`io.modelcontextprotocol/events`) extension natively; `list_recent_events`, `subscribe_events`, and the rest of the server work through standard MCP tools.
- **ChatGPT (Custom MCP Server):** Lists webhook-only Events support in the client matrix; `subscribe_events` (including webhook mode), `list_recent_events` fallback, and `create_order` outbox emission work seamlessly.

## Verification

- `npm run typecheck` passed (`wrangler types && tsc`, 0 errors).
- `npm test` passed: 9 test files, 40/40 tests passed in the Workers runtime, including `test/events/events.spec.ts` (webhook SSRF validation, `eventId` deduplication, cross-company isolation, forced RLS, and single-fire monthly threshold).
- `npm run eval:retrieval` passed (10/10 policy top-3, 2/2 abstentions, 3/3 hybrid product-code top-1).
- Deployed to `https://learn-mcp-step-15.q19071251.workers.dev/mcp`.
- Tested in **Claude** (shared tier `org_141c6ec930e9`) and **ChatGPT** (shared tier `org_141c6ec930e9`):
  - `claude.png` & `claude-2.png`: `subscribe_events` (`*`, `poll`), `create_order` (`ORD-2026-A79BCF`, PKR 510,000), `list_recent_events`, and triggering `generate_sales_report` (`rep_7a704374-15b`).
  - `claude-3.png` & `claude-4.png`: `Sales Report Task` published (`PKR 3,777,500`, `19` orders) and `order.created` (`evt_01497a4e-502`) + `sales.threshold_reached` (`evt_06183938-1b2`) events summary.
  - `chatgpt.png`, `chatgpt-2.png`, & `chatgpt-3.png`: `subscribe_events`, `create_order` (`ORD-2026-F1ECD9`), `list_recent_events` showing both `order.created` and `sales.threshold_reached`, and starting `rep_2bbee903-b5c`.
  - `chatgpt-4.png`, `chatgpt-5.png`, & `chatgpt-6.png`: `get_report_status` for `rep_2bbee903-b5c` showing `Published` (`100%`, `PKR 3,777,500`, `19` orders), monthly revenue chart, and product/customer performance.


## In My Words

Stockroom now tells managers when something important happens, such as a new order or a monthly sales target being crossed, instead of making them check every hour. Each alert has a unique ID so repeats are ignored, and apps that can't receive live alerts can ask for the latest ones.

## Reflection

- **What I learned:** how an MCP server can announce business events like new orders and crossed sales thresholds, and how clients can receive them by polling, push or webhook.
- **What was hard and how I got past it:** Making sure a slow client or a repeated delivery couldn't cause trouble, so I sent events through a queue and gave each one a unique ID so duplicates can be ignored.
- **What I will learn next on my own:** how to keep event payloads free of personal data, retry failed webhook deliveries, and handle apps that don't support events yet by using the polling fallback.
