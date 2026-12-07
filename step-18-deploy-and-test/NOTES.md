Live URL: https://learn-mcp-step-18.q19071251.workers.dev/mcp

## What I Built

- Copied `step-17-testing-and-observability/` into `step-18-deploy-and-test/`, updated all identifiers to `learn-mcp-step-18`, set `compatibility_date` to `2026-12-07`, and provisioned fresh Step 18 resources:
  - **Neon branch:** `step-18` (`br-late-lake-bd92ety4` on `learn-mcp-shared`, parent `step-17` `br-floral-wind-bdn67w5y`, expiration `Never`, compute `ep-morning-meadow-bdrbq1fz`)
  - **Production / default (`learn-mcp-step-18`):**
    - D1: `learn-mcp-step-18-auth` (`fc5300ae-7fba-46bd-b63b-468395f80cd5`) with migrations `0001_better_auth.sql`, `0002_tenants.sql`, `0003_audit_logs.sql` applied locally and remotely
    - KV: `learn-mcp-step-18-settings` (`341f885b1cba473e9b65d8de3df4a275`)
    - Queues: `learn-mcp-step-18-order-imports` (+ `learn-mcp-step-18-order-imports-dlq`) and `learn-mcp-step-18-events` (+ `learn-mcp-step-18-events-dlq`)
    - Workflow: `learn-mcp-step-18-sales-report`
    - Secrets: `BETTER_AUTH_SECRET`, `REQUEST_STATE_SECRET` via `wrangler secret put`
  - **Staging (`learn-mcp-step-18-staging`):**
    - D1: `learn-mcp-step-18-auth-staging` (`17626275-aa07-4e04-93c9-0e0d757a047a`) with all 3 migrations applied remotely
    - KV: `learn-mcp-step-18-settings-staging` (`b8c1776a865c4c64bec79bba370a9a7e`)
    - Queues: `learn-mcp-step-18-order-imports-staging` (+ DLQ) and `learn-mcp-step-18-events-staging` (+ DLQ)
    - Workflow: `learn-mcp-step-18-sales-report-staging`
    - Secrets: `BETTER_AUTH_SECRET`, `REQUEST_STATE_SECRET` via `wrangler secret put --env staging`
  - **Hyperdrive:** Reused `df62d9d12d8246bf87dadd916717ec15` (`DB`) and `cdc88b7f4b8d4a25ae321022a2ce5fed` (`DB_DEDICATED`) due to the Cloudflare account free-tier limit of 10 Hyperdrive configs (`code: 2019`).
- Configured multi-environment Wrangler setup (`wrangler.jsonc` with top-level, `env.staging`, and `env.production`) and npm deploy/migrate scripts (`deploy:staging`, `deploy:production`, `db:migrate:staging`, `db:migrate:production`) in [package.json](./package.json).
- Extended CI/CD in [../.github/workflows/step-18-ci.yml](../.github/workflows/step-18-ci.yml):
  - `verify` runs `check:arch`, `typecheck`, `test`, `eval:retrieval`, and offline `evals` on every push/PR.
  - `deploy-staging` deploys to `learn-mcp-step-18-staging` on pushes to `main`.
  - `eval-staging` runs `scripts/evals.ts` against staging with `MIN_EVAL_PASS_RATE=0.90` and blocks promotion on regression.
  - `deploy-production` requires manual approval via the GitHub `production` environment before deploying `learn-mcp-step-18`.
- Added cross-client manual test plan ([TEST_PLAN.md](./TEST_PLAN.md)) and release/rollback runbook ([RELEASE_CHECKLIST.md](./RELEASE_CHECKLIST.md)).

## Verification

- `npm run check:arch`: PASSED (all 5 boundary rules satisfied).
- `npm run typecheck`: PASSED (`wrangler types && tsc`, 0 errors).
- `npm test`: PASSED (11 test files, 48/48 tests passed in the Workers runtime).
- `npm run eval:retrieval`: PASSED (`10/10` policy top-3, `2/2` abstentions, `3/3` hybrid product-code top-1, `2/2` product-meaning).
- `npm run evals`: PASSED (`30/30` offline prompt-to-tool validation against `src/server.ts`).
- Deployed staging (`https://learn-mcp-step-18-staging.q19071251.workers.dev/mcp`, Version `71d918ae-852c-4275-982a-104954279de8`) and production (`https://learn-mcp-step-18.q19071251.workers.dev/mcp`, Version `ea855e17-aeee-4f10-a4d4-6ba5b037da77`).
- Practice rollback on staging: uploaded Version `a5ddffe6-3764-46ec-bac4-94fafc4f35b8` and rolled back to `71d918ae-852c-4275-982a-104954279de8` (`"Practice rollback verification"`).
- Cross-client testing in **Claude** (`claude.png`, `claude-2.png`, `claude-3.png`) and **ChatGPT** (`chatgpt.png`, `chatgpt-2.png`, `chatgpt-3.png`, `chatgpt-4.png`, `chatgpt-5.png`): verified `get_sales_summary` (Sales Revenue Chart widget), `list_orders` (Sales Orders widget), semantic search/policy abstention, `company-playbook` skill, and `SalesReportWorkflow` (`get_report_status` Sales Report Task widget) on `https://learn-mcp-step-18.q19071251.workers.dev/mcp` under `Muhammad Usman's Company` (`org_4cf9b68c0450`).

## In My Words

Stockroom is ready to go live for paying customers without risking their workspaces on every change. Updates now go to a staging environment first, where automated checks, evals, and a cross-client test plan catch issues before they reach production—and if something still slips through, one rollback brings the last good version back right away.

## Reflection

- **What I learned:** how to ship a remote MCP server safely using separate staging and production environments, secrets per environment, a CI gate that runs tests and evals before promoting, instant rollbacks, and a manual test plan for both Claude and ChatGPT.
- **What was hard and how I got past it:** Keeping staging and production completely isolated while making sure the same server works cleanly across both Claude and ChatGPT, so I separated their D1, KV, Queues, Workflows, and secrets in `wrangler.jsonc`, practiced a rollback on staging, and verified every tool and widget in both clients.
- **What I will learn next on my own:** how to wire up a custom domain with updated OAuth token audiences, set automated alerts on production error rates and latency, and run live Claude API evals in CI on every release.
