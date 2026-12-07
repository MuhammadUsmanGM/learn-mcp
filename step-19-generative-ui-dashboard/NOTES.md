Live URL: https://learn-mcp-step-19.q19071251.workers.dev/mcp

## What I Built

- Copied `step-18-deploy-and-test/` into `step-19-generative-ui-dashboard/`, updated all identifiers to `learn-mcp-step-19`, set `compatibility_date` to `2026-12-07`, and provisioned fresh Step 19 resources:
  - **Neon branch:** `step-19` (`br-tiny-water-bdm3j8cc` on `learn-mcp-shared`, parent `step-18` `br-late-lake-bd92ety4`, expiration `Never`, compute `ep-winter-star-bd8ujjrk`)
  - **D1:** `learn-mcp-step-19-auth` (`4423264a-146e-48dc-80b5-faf546867710`) with migrations `0001_better_auth.sql`, `0002_tenants.sql`, `0003_audit_logs.sql` applied locally and remotely
  - **KV:** `learn-mcp-step-19-settings` (`6432bc9653274f8f9821e25d8c54700c`)
  - **Queues:** `learn-mcp-step-19-order-imports` (+ DLQ) and `learn-mcp-step-19-events` (+ DLQ)
  - **Workflow:** `learn-mcp-step-19-sales-report`
  - **Hyperdrive:** Reused `df62d9d12d8246bf87dadd916717ec15` (`DB`) and `cdc88b7f4b8d4a25ae321022a2ce5fed` (`DB_DEDICATED`) due to the 10-Hyperdrive free-tier limit.
- Built the composable **5-widget Generative UI library** (`widgets/` -> `src/widgets/generated.ts`):
  - `ui://stockroom/kpi-card.html` (`widgets/kpi-card.tsx`): executive KPI summary card (revenue, orders, AOV, fulfillment rate, next-quarter run-rate forecast, top customer/product, pending imports, and draft status).
  - `ui://stockroom/sales-chart.html` (`widgets/sales-chart.tsx`): interactive sales chart with month/product/customer switcher.
  - `ui://stockroom/orders-table.html` (`widgets/orders-table.tsx`): paginated, filterable orders table.
  - `ui://stockroom/order-form.html` (`widgets/order-form.tsx`): interactive order entry form.
  - `ui://stockroom/task-status.html` (`widgets/task-status.tsx`): live Workflow progress and sales report status.
- Added `get_sales_kpis` (`src/sales-queries.ts`, `src/server.ts`) computing server-side aggregates from Neon + pending import count + Durable Object `USER_STATE.getDraft()`, linked to `ui://stockroom/kpi-card.html`.
- Updated [skills/monthly-sales-review/SKILL.md](./skills/monthly-sales-review/SKILL.md) with the 10-intent-to-widget map so the model selects the right widget(s) from plain-language requests.
- Added the 20-prompt dashboard eval set ([evals/dashboard-prompts.json](./evals/dashboard-prompts.json), `npm run eval:dashboard`), unit/contract tests ([test/dashboard/dashboard.spec.ts](./test/dashboard/dashboard.spec.ts)), and CI workflow ([../.github/workflows/step-19-ci.yml](../.github/workflows/step-19-ci.yml)).

## Verification

- `npm run check:arch`: PASSED (all 5 boundary rules satisfied).
- `npm run typecheck`: PASSED (`wrangler types && tsc`, 0 errors).
- `npm test`: PASSED (12 test files, 51/51 tests passed in the Workers runtime, including `test/dashboard/dashboard.spec.ts`).
- `npm run eval:retrieval`: PASSED (`10/10` policy top-3, `2/2` abstentions, `3/3` hybrid product-code top-1, `2/2` product-meaning).
- `npm run eval:dashboard`: PASSED (`20/20` intent prompts mapped to registered tools & widgets).
- `npm run evals`: PASSED (`30/30` offline prompt-to-tool validation).
- Cross-client testing in **Claude** (`claude.png`, `claude-2.png`) and **ChatGPT** (`chatgpt.png`, `chatgpt-2.png`, `chatgpt-3.png`, `chatgpt-4.png`): verified intent-driven widget selection across `get_sales_kpis` (`Sales & Operations KPIs` card), `get_sales_summary` (`Sales Revenue Chart`), and `list_orders` (`Sales Orders` table) on `https://learn-mcp-step-19.q19071251.workers.dev/mcp` (and fixed `public.import_jobs` -> `public.imports` in `src/sales-queries.ts` after ChatGPT surfaced the missing table name).

## Where Generative UI Worked Well vs. Where a Fixed UI Is Better

- **Generative UI wins:** Executive questions (*"How did we do last quarter?"*, *"Compare revenue by product"*, *"Pending imports and my draft order"*) go straight to the right widget (`kpi-card`, `sales-chart`, or `orders-table`) without forcing managers to click through menus.
- **Fixed UI is better:** High-frequency, repetitive data entry (creating multi-line orders with validation) and strict administrative workflows (settings, audit-log review) are faster and more predictable in a dedicated form or fixed view.

## In My Words

Stockroom's sales dashboard no longer forces managers to click through menus. They ask a plain question—like how last quarter went, what the forecast looks like, or which products drove revenue—and the assistant picks and fills the right interactive widget directly from live company data.

## Reflection

- **What I learned:** how to refactor widgets into a composable MCP Apps library (`kpi-card`, `sales-chart`, `orders-table`, `order-form`, `task-status`), map user intents to tools and widgets via a skill, and evaluate prompt-to-widget selection across Claude and ChatGPT.
- **What was hard and how I got past it:** Making sure the model picks the right widget without sending raw order rows to the chat, so I added `get_sales_kpis` to compute server-side totals and wrote 20 intent-mapping evals (`eval:dashboard`) to verify tool and widget selection.
- **What I will learn next on my own:** how to combine multiple widgets into a single multi-panel briefing for executive reviews and tune tool descriptions when Claude and ChatGPT diverge on tool choice.
