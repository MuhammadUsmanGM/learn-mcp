Live URL: https://learn-mcp-step-14.q19071251.workers.dev/mcp

## What I Built

- Copied `step-13-cloudflare-workflows/` into `step-14-tasks/`, updated all identifiers to `learn-mcp-step-14`, and provisioned dedicated Step 14 resources:
  - Neon branches `step-14` (parent `step-13`, expiration `Never`) on both `learn-mcp` (shared: `br-lingering-violet-bd8hovnm`) and `learn-mcp-02` (dedicated: `br-hidden-surf-be3yob16`)
  - D1 `learn-mcp-step-14-auth` (`8ceceaf2-0ce1-412d-9555-bbd897303caf`)
  - KV `learn-mcp-step-14-settings` (`d1fb1dc0ca8b4c53898b1d39e3618c9a`)
  - Hyperdrive (`--caching-disabled=true`): `DB` (`6589fe4a0db54f7bbc783d687b30289a`) and `DB_DEDICATED` (`457faa3259e44db78c612ce659b07b7d`)
  - Queues: `learn-mcp-step-14-order-imports` and `learn-mcp-step-14-order-imports-dlq`
  - Cloudflare Workflow: `generate_sales_report` (`SalesReportWorkflow`)
- Applied Migration `011_tasks_progress.sql` adding `months`, `progress_percent`, `progress_message`, `input_required_payload`, and `input_required`/`cancelled` states to `public.report_runs` & `public.sales_reports`.
- Implemented the **MCP Tasks** protocol adapter (`src/tasks.ts`):
  - Registers `tasks` server capabilities (`list`, `cancel`, `requests.tools.call`) and handlers for `tasks/get`, `tasks/result`, `tasks/list`, `tasks/cancel`, and `tasks/update`.
  - Exposes `generate_sales_report` as a task-capable tool (`ui://stockroom/task-status.html` widget), while keeping `start_sales_report`, `get_report_status`, and `approve_report` as the fallback for clients without Tasks support.
  - Supports >12-month reports moving to `input_required` (`step.waitForEvent("wait-for-large-report-confirm")`), resuming or cancelling on `tasks/update`, and cancelling if the starter is removed from the company while waiting.
  - Enforces strict tenant ownership on `tasks/get` and `tasks/cancel` (foreign task IDs return the same `not found` error as missing ones) and terminates the Workflow instance on cancel.
- Built the `TaskStatus` React widget (`widgets/task-status.tsx`, `ui://stockroom/task-status.html`) showing live progress bar, status badge, and finished report totals.

## Client Support Status

- **Claude (claude.ai / Claude Desktop):** MCP Tasks (`io.modelcontextprotocol/tasks`) is in Beta / GA rollout on Claude Pro, Max, and Ultra plans; fallback tools (`start_sales_report` / `get_report_status`) + `TaskStatus` widget also work everywhere.
- **ChatGPT (Custom MCP Server):** Does not yet support the MCP Tasks extension natively; uses `generate_sales_report` / `start_sales_report` + `get_report_status` + `TaskStatus` widget seamlessly.

## Verification

- `npm run typecheck` passed (`wrangler types && tsc`, 0 errors).
- `npm test` passed: 8 test files, 37/37 tests passed in the Workers runtime, including `test/tasks/tasks.spec.ts` (status mapping, `input_required` authority-at-runtime removal check, tenant ownership & Workflow termination on cancel).
- `npm run eval:retrieval` passed (10/10 policy top-3, 2/2 abstentions, 3/3 hybrid product-code top-1).
- Deployed to `https://learn-mcp-step-14.q19071251.workers.dev/mcp`.
- Tested in **Claude** (shared tier `org_141c6ec930e9`, task `rep_3612cdbc-e40`) and **ChatGPT** (dedicated enterprise tier `org_cecb8f981f90`, task `rep_bc0566ed-625`):
  - `claude.png`: `generate_sales_report` in Claude rendering the `Sales Report Task` widget (`Queued`, 10%) and returning task handle `rep_3612cdbc-e40`.
  - `claude-2.png` & `claude-3.png`: `get_report_status` rendering the completed `Sales Report Task` widget (`Published`, `100%`, `21` orders, `PKR 3,006,200` total revenue, `Top Products` table) and monthly breakdown.
  - `chatgpt.png` & `chatgpt-2.png`: `generate_sales_report` in ChatGPT rendering `TaskStatus` (`Queued` / `Working`, `rep_bc0566ed-625`, poll interval 2s).
  - `chatgpt-3.png` & `chatgpt-4.png`: `get_report_status` in ChatGPT confirming `Published` (`100%`, Workflow `complete`) with the green `TaskStatus` progress bar.

## In My Words

Stockroom can run long jobs like year-end sales reports as standard tasks in Claude, so Claude can follow progress, fetch the finished report and cancel it without custom status checks. Each report belongs to its company, so no one can look up another company's job by guessing an ID.

## Reflection

- **What I learned:** To expose a long Workflow as a standard MCP task, so the client can follow its progress with a task handle, fetch the result and cancel it.
- **What was hard and how I got past it:** Making sure a guessed task ID couldn't reveal another company's report, so I checked that every task belongs to the caller's company before answering.
- **What I will learn next on my own:** To handle approvals that never arrive, such as timeouts and reminders, and how the standard Tasks feature improves on checking progress by hand.
