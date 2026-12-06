Live URL: https://learn-mcp-step-12.q19071251.workers.dev/mcp

# Step 12 Notes — Background Work with Queues

## What I Built

- **Queues & Dead-Letter Queue (`wrangler.jsonc`):** Created `learn-mcp-step-12-order-imports` (bound as `ORDER_IMPORTS_QUEUE`) and `learn-mcp-step-12-order-imports-dlq` with `max_batch_size: 10`, `max_batch_timeout: 5`, and `max_retries: 3` so Step 12 never shares queue names or steals messages from later steps.
- **Imports schema under forced RLS (`db/migrations/009_imports_queue.sql`):** Added `public.imports` (`org_id`, `id`, `user_id`, `status`, `total_rows`, `rows_done`, `rows_failed`, `refusal_reason`) and `public.import_rows` (`org_id`, `import_id`, `row_number`, `status`, `order_id`, `error_reason`) to both `step-12` Neon branches with forced RLS (`USING` + `WITH CHECK`), `TRUNCATE` revoked, and least-privilege `stockroom_connector` grants.
- **`bulk_import_orders` (`src/imports.ts`, `src/server.ts`):** Validates CSV headers (`customerId,productId,quantity,orderDate,notes`) and inline size limits (256 KB / 1,000 rows), records the import in Neon, splits rows into batches of 50 wrapped in the Step 7 `TenantEnvelope` (`{ orgId, userId, requestId }`), sends them to `ORDER_IMPORTS_QUEUE`, and returns `importId` immediately (checked against the 20/min `UserState` write rate limit).
- **Idempotent queue & DLQ consumers (`src/index.ts`, `src/imports.ts`):**
  - Re-checks live D1 membership (`resolveTenantContext`) at run time before writing; if the user was removed mid-import, marks the import `refused` and skips remaining batches.
  - Uses deterministic `IMP-<import>-R<row>` order IDs + `ON CONFLICT (org_id, import_id, row_number) DO NOTHING` and per-row `SAVEPOINT`s so at-least-once redeliveries never create duplicate orders and one bad row never poisons valid rows in the same batch.
  - Dead-letter queue consumer (`learn-mcp-step-12-order-imports-dlq`) marks exhausted rows as `failed` so imports always finish cleanly instead of hanging.
- **`get_import_status`:** Read-only tool scoped strictly to `(org_id, import_id, user_id)` returning `rowsDone`, `rowsFailed`, `finished`, and up to 10 sample row failure reasons.
- **Looking ahead — File Uploads extension:** Today `bulk_import_orders` accepts inline CSV text (capped at 256 KB / 1,000 rows) because arguments pass through the model's context. Once MCP's experimental File Uploads extension (`experimental-ext-file-uploads`) is supported in clients, `bulk_import_orders` would return a pre-signed Cloudflare R2 upload URL scoped under `org:<orgId>:imports/<importId>.csv`, and the queue consumer would stream batches directly from R2 without CSV bytes ever entering model context.

## Verification

- `npm run build:widgets` + `npm run typecheck` (`wrangler types && tsc`): passed with 0 errors.
- `npm test` (`vitest run` with `remoteBindings: false`): **31 / 31** tests passed (`test/queues/imports.spec.ts` 4/4 including CSV validation, deterministic `importOrderId`, mid-import user removal refusal, and forced RLS checks; `test/state/userstate.spec.ts` 8/8; `test/tenancy/isolation.spec.ts` 7/7; `test/retrieval/retrieval.spec.ts` 6/6; `test/skills/skills.spec.ts` 4/4; `test/widgets/widgets.spec.ts` 2/2).
- `npm run eval:retrieval`: passed 10/10 found-in-top-3 + 2/2 abstentions.
- CI workflow added: `.github/workflows/step-12-ci.yml`.
- Deployed to Cloudflare Workers (Account #2): `https://learn-mcp-step-12.q19071251.workers.dev/mcp`.
- Tested in **Claude** (shared tier `org_141c6ec930e9`, import `imp_2fb1fb5c-766`) and **ChatGPT** (dedicated enterprise tier `org_cecb8f981f90`, import `imp_09a763fe-6eb`):
  - `claude.png`: `bulk_import_orders` in Claude importing 5 CSV rows (3 succeeded, 2 failed).
  - `claude-2.png`: `get_import_status` in Claude showing `completed_with_errors`, 3 of 5 succeeded, and failed-row reasons (`CUST-UNKNOWN` not found, `items.0.quantity` at least 1).
  - `chatgpt.png`: `bulk_import_orders` in ChatGPT queuing import `imp_09a763fe-6eb` (5 rows, 1 batch, status `Queued`).
  - `chatgpt-2.png` & `chatgpt-3.png`: `get_import_status` in ChatGPT showing `Completed with errors` (3 succeeded, 2 failed) and exact failed-row reasons (`ENT-MISSING` not found, `SKU-TEA-01` quantity `-5` must be at least 1).

## In My Words

Stockroom now lets a new customer's old orders be imported from a CSV file in the background, while the chat keeps working. You get an import ID straight away and can ask for progress later, including which rows failed and why. It also keeps draft orders, sales reports, policy search and company rules, all separate for each business.

## Reflection

- **What I learned:** Using Cloudflare Queues to run a large CSV import in the background, with a producer tool that queues batches and a consumer that saves them to Neon.
- **What was hard and how I got past it:** The hard part was that a queue can deliver the same message twice, so I keyed each write by import ID and row number to make retries safe and avoid duplicate orders.
- **What I will learn next on my own:** To handle failed batches with retries and a dead-letter queue, and how file uploads could replace sending the CSV through the model.