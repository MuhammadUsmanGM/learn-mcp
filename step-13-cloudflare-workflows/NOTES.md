Live URL: https://learn-mcp-step-13.q19071251.workers.dev/mcp

## What I Built

- Copied `step-12-queues/` into `step-13-cloudflare-workflows/`, updated all identifiers to `learn-mcp-step-13`, and provisioned dedicated Step 13 resources:
  - Neon branches `step-13` (parent `step-12`, expiration `Never`) on both `learn-mcp` (shared: `br-mute-recipe-bdxwsxj9`) and `learn-mcp-02` (dedicated: `br-raspy-mouse-bextrtbs`)
  - D1 `learn-mcp-step-13-auth` (`5c343331-1487-4094-98f6-2fa9dcddd457`)
  - KV `SETTINGS_CACHE` (`012715442c874f4eb149afcac7ac1383`)
  - Hyperdrive (`--caching-disabled=true`): `DB` (`f90554a5b8db4db58dad42ea5cc33093`) and `DB_DEDICATED` (`303097885bf44505ab01f25c25ac43e2`)
  - Queues: `learn-mcp-step-13-order-imports` and `learn-mcp-step-13-order-imports-dlq`
  - Cloudflare Workflow: `generate_sales_report` (`SalesReportWorkflow`, bound as `SALES_REPORT_WORKFLOW`)
- Applied Migration `010_sales_reports.sql` (`public.report_runs` and `public.sales_reports`) with forced RLS (`USING` + `WITH CHECK`), composite `(org_id, run_id)` primary key, and `REVOKE TRUNCATE`.
- Built `SalesReportWorkflow` in `src/workflows/sales-report.ts` with durable steps:
  - `mark-running`: updates `public.report_runs` to `running`.
  - `read-sales-page-<n>`: reads a calendar year of non-cancelled orders in deterministic pages through the tenant router (`forTenant`).
  - `compute-report`: aggregates totals by month, product, and customer.
  - `save-draft-report`: idempotent `ON CONFLICT (org_id, run_id) DO UPDATE` upsert into `public.sales_reports`, setting status to `awaiting_approval`.
  - `wait-for-approval`: `step.waitForEvent("wait-for-approval", { type: "report-approval", timeout: "7 days" })` — pauses with zero CPU until `approve_report` sends the event.
  - `publish-report`: re-checks live D1 membership and `admin` role for the approver and membership for the starter right before publishing; refuses if either lost authority.
- Registered three MCP tools in `src/server.ts`: `start_sales_report`, `get_report_status`, and `approve_report`.

## Verification

- `npm run typecheck` passed (`wrangler types && tsc`, 0 errors).
- `npm test` passed: 7 test files, 34/34 tests passed in the Workers runtime, including `test/workflows/sales-report.spec.ts` (deterministic aggregation, non-admin approval rejection, runtime approver-demotion refusal, and forced RLS / idempotency checks).
- `npm run eval:retrieval` passed (10/10 policy top-3, 2/2 abstentions, 3/3 hybrid product-code top-1).
- Deployed to `https://learn-mcp-step-13.q19071251.workers.dev/mcp` (Version `874a3c64-83e5-4488-8a0b-33c54a554426`).
- Tested in **Claude** (shared tier `org_141c6ec930e9`, run `rep_714e6e43-753`) and **ChatGPT** (dedicated enterprise tier `org_cecb8f981f90`, run `rep_48f72e09-e14`), plus verified in the Cloudflare Workflows dashboard:
  - `claude.png` & `claude-2.png` & `claude-3.png`: `start_sales_report` -> `rep_714e6e43-753`, `get_report_status` reaching `awaiting_approval` with 2026 totals (21 orders, PKR 3,006,200 revenue), monthly breakdown, top products, and top customers.
  - `claude-4.png`: `approve_report` + `get_report_status` confirming `published` and workflow completion.
  - `chatgpt.png` & `chatgpt-2.png`: `start_sales_report` -> `rep_48f72e09-e14`, `get_report_status` reaching `awaiting_approval` (`currentStep: wait-for-approval`).
  - `chatgpt-3.png`: `approve_report` + `get_report_status` confirming `published` (`workflowStatus: complete`, published `6 Dec 2026, 13:56:27 UTC`).
  - `workflow-diagram.png` & `cloudflare-workflows.png`: Cloudflare Dashboard `Workflows > generate_sales_report` step graph and completed instances view.

## In My Words

Stockroom MCP can build a full year-end sales report in the background, and it pauses until a manager approves it before publishing. Even if something crashes along the way, the job picks up where it stopped. User can ask for its progress any time, while draft orders, bulk imports, sales charts and policy search keep working. In production, Cloudflare R2 could be used instead of Neon, for storing the final report and intermediate data, but Neon is used here for consistency with the rest of the app.

## Reflection

- **What I learned:** To use Cloudflare Workflows to run a long report as saved steps that survive crashes, with a pause that waits for a manager's approval before publishing.
- **What was hard and how I got past it:** Dealing with failed steps which get retried, so I made each step safe to repeat and checked the approver's live admin role again at the final publish step.
- **What I will learn next on my own:** To handle approvals that never arrive, such as timeouts and reminders, and how the standard Tasks feature improves on checking progress by hand.