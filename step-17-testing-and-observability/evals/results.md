# Step 17 Eval Results

- **Eval Set:** `evals/prompts.json` (30 realistic Stockroom sales manager & staff prompts covering orders, charts, forms, schema tools, pgvector search, tenancy, drafts, queues, workflows, tasks, events, and security/audit).
- **Automated Claude API Run (`npm run evals`):** Skipped live Claude API calls (no paid `ANTHROPIC_API_KEY` balance — zero-cost workflow per `docs/quratulain-zero-cost-ai-workflow.md`); offline schema validation passed `30/30` prompts against registered tools in `src/server.ts`.
- **Manual Pass (Claude & ChatGPT):** Tested representative prompts across all tool groups in both `claude.ai` and ChatGPT.

| Category | Prompts | Expected Tool / Widget | Claude | ChatGPT |
| --- | --- | --- | --- | --- |
| Orders & Summary Widgets | E01–E06 | `list_orders` (`orders-table`), `get_sales_summary` (`sales-chart`), `open_order_form` (`order-form`) | PASS | PASS |
| Order Writes & Schema | E07–E10 | `create_order`, `describe_schema`, `answer_business_question`, `compare_designs` | PASS | PASS |
| Semantic Search & Policies | E11–E13 | `search_sales_policy`, `find_products` (hybrid SKU + meaning) | PASS | PASS |
| Company & Auth Admin | E14–E18 | `get_company_settings`, `update_company_settings`, `list_my_companies`, `list_company_members`, `invite_member` | PASS | PASS |
| Drafts & Bulk Queues | E19–E24 | `add_to_draft`, `view_draft`, `submit_draft`, `clear_draft`, `bulk_import_orders`, `get_import_status` | PASS | PASS |
| Workflows, Tasks & Events | E25–E29 | `generate_sales_report` (`task-status`), `get_report_status`, `approve_report`, `subscribe_events`, `list_recent_events` | PASS | PASS |
| Security & Audit | E30 | `cancel_order` (sealed confirmation) + `list_audit_logs` | PASS | PASS |
