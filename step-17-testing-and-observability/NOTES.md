Live URL: https://learn-mcp-step-17.q19071251.workers.dev/mcp

## What I Built

- Copied `step-16-security-hardening/` into `step-17-testing-and-observability/`, updated all identifiers to `learn-mcp-step-17`, and provisioned Step 17 resources:
  - Neon branch `step-17` (`br-floral-wind-bdn67w5y` on `learn-mcp-shared`, parent `step-16`, expiration `Never`)
  - D1 `learn-mcp-step-17-auth` (`773546b9-a189-47a2-b347-8191b9471aef`)
  - KV `learn-mcp-step-17-settings` (`b02c4785160c46529960b36c4e83cc54`)
  - Queues: `learn-mcp-step-17-order-imports` (+ DLQ) and `learn-mcp-step-17-events` (+ DLQ)
  - Workflow: `learn-mcp-step-17-sales-report`
- Added structured observability (`src/observability.ts`, `wrangler.jsonc` `observability: { enabled: true, head_sampling_rate: 1 }`, [OBSERVABILITY.md](./OBSERVABILITY.md)):
  - `logToolCall`: structured JSON logs without secrets or PII.
  - `withSpan`: timed spans (`db.forTenant`, `queue.publish_events`, `workflow.start_sales_report`) keyed by `traceId`.
- Defined architectural boundaries in [ARCHITECTURE.md](./ARCHITECTURE.md) and enforced them in CI (`.github/workflows/step-17-ci.yml`) via [scripts/check-architecture.sh](./scripts/check-architecture.sh).
- Built the 30-prompt eval set in [evals/prompts.json](./evals/prompts.json), runner [scripts/evals.ts](./scripts/evals.ts) (`npm run evals`), and results table [evals/results.md](./evals/results.md).
  - Note: Automated live Claude API evals were skipped because no paid `ANTHROPIC_API_KEY` balance is configured (zero-cost workflow per `docs/quratulain-zero-cost-ai-workflow.md`); offline schema validation passed `30/30` prompts and manual passes were completed in Claude & ChatGPT.

## Deliberate Architecture Check Failure

Temporarily added `import { Client } from "pg";` to `src/server.ts` and ran `bash scripts/check-architecture.sh`:

```text
FAIL [Rule 1 (direct pg import outside src/db.ts)]:
src/server.ts:1:import { Client } from "pg";
Architecture check FAILED (1 rule violation(s)).
```

After undoing that edit, `npm run check:arch` passed:

```text
Architecture check PASSED (all 5 boundary rules satisfied).
```

## Verification

- `npm run check:arch` passed.
- `npm run typecheck` passed (`wrangler types && tsc`, 0 errors).
- `npm test` passed: 11 test files, 48/48 tests passed in the Workers runtime, including `test/observability/observability.spec.ts`.
- `npm run evals` passed (`30/30` offline prompt-to-tool validation) and `npm run eval:retrieval` passed.
- Deployed to `https://learn-mcp-step-17.q19071251.workers.dev/mcp`.
- Tested in **Claude** (`claude.png`, `claude-2.png`) and **ChatGPT** (`chatgpt.png`, `chatgpt-2.png`, `chatgpt-3.png`, `chatgpt-4.png`): `get_sales_summary` rendered the Sales Revenue Chart (`PKR 3,777,500`, `19` orders) and `find_products` (`"keeping vaccines cold"`) completed cleanly in both clients.
- **Cloudflare Observability** (`observability.png`, `observability-2.png`): `learn-mcp-step-17` Observability -> Events view showing live `POST https://learn-mcp-step-17.q19071251.workers.dev/mcp` invocations (`50` Success, `2` Errors) and per-request event logs.

## In My Words

Stockroom now has a safety net for its weekly changes. Automated tests and 30 sample prompts check that the assistant still picks the right tools, and detailed logs show who did what and where something broke. The server behaves the same for your team, but a reworded tool description or a bad update should now be caught before customers notice.

## Reflection

- **What I learned:** to protect an MCP server with unit, integration and isolation tests, evals that check which tool the model picks, and structured logs and traces for every tool call.
- **What was hard and how I got past it:** The hard part was that a reworded tool description can silently change which tool the model chooses, so I wrote 30 realistic eval prompts with expected tools and ran them against each client.
- **What I will learn next on my own:** how to track eval results over time, set alerts on error rates and slow tool calls, and run the same checks automatically in CI before every deploy.
