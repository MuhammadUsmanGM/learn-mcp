# Observability Runbook — `learn-mcp-step-17`

## 1. Where to Look When Something Breaks

1. **Cloudflare Dashboard -> Workers & Pages -> `learn-mcp-step-17` -> Observability**
   - **Logs:** Filter structured JSON logs (`observability.enabled = true`, `head_sampling_rate = 1`).
     - Tool calls emit `event = "mcp.tool.call"` with `tool`, `orgId`, `userId`, `requestId`, `durationMs`, `status`, and `errorType`.
     - Sub-operations emit `event = "mcp.span"` with `span` (`db.forTenant`, `queue.publish_events`, `workflow.start_sales_report`), `traceId`, and `durationMs`.
   - **Traces:** Search by `traceId` (`requestId`) to follow a single MCP call across Hyperdrive/Neon, Queues, Durable Objects, and Workflows.
   - **Metrics:** Inspect request volume, error rate, and CPU time per deployment version.
2. **Workflows (`Compute -> Workflows -> learn-mcp-step-17-sales-report`)**
   - Inspect per-step retries, saved outputs, and `waitForEvent` pauses for any `runId`.
3. **D1 Audit Logs (`list_audit_logs` tool)**
   - Company admins can query recent `ok` / `denied` / `error` tool calls scoped to their `orgId`.

## 2. Privacy & Secret Hygiene

- Structured logs and spans **never** include customer phone numbers, emails, raw JWTs, `BETTER_AUTH_SECRET`, `REQUEST_STATE_SECRET`, or Postgres connection strings.
