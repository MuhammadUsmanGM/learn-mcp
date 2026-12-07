# Release Checklist — `learn-mcp-step-18`

## 1. Pre-Release Gate

- [x] **Architecture check:** `npm run check:arch` passes (0 boundary violations).
- [x] **Typecheck & unit/integration/isolation tests:** `npm run typecheck` and `npm test` pass in the Workers runtime.
- [x] **Retrieval & prompt evals:** `npm run eval:retrieval` and `npm run evals` pass against staging with no pass-rate regression.
- [x] **Secrets audit:** No secrets in `wrangler.jsonc` or git diff; `BETTER_AUTH_SECRET` and `REQUEST_STATE_SECRET` set via `wrangler secret put` in both `staging` and `production`.
- [x] **Database migrations:** D1 (`npm run db:migrate:staging` / `db:migrate:production`) and Neon branch migrations applied before Worker deploy.
- [ ] **Versioning & Changelog:** Bump `version` in `package.json` and `src/server.ts` (`McpServer({ name, version })`), and record breaking or additive tool schema changes in `CHANGELOG.md` (with transition notice if a response field changes).

## 2. Gradual Rollout & Deploy

1. Deploy to staging first:
   ```bash
   npm run deploy:staging
   ```
2. Run the cross-client smoke test (`TEST_PLAN.md`) and automated evals against staging.
3. Upload a production version without shifting 100% traffic immediately:
   ```bash
   npm run build:widgets && npx wrangler versions upload --env production
   ```
4. Shift 10% -> 50% -> 100% traffic via `npx wrangler versions deploy --env production` (or promote via GitHub Actions manual approval in the `production` environment).

## 3. Post-Release Observability (First 30–60 Minutes)

Watch **Cloudflare Dashboard -> Workers & Pages -> `learn-mcp-step-18` -> Observability**:

- **Error rate:** Watch `mcp.tool.call` events with `status: "error"` and HTTP `5xx` responses. Any spike > 1% triggers immediate rollback.
- **Latency (p95 / p99):** Watch `durationMs` on `get_sales_summary`, `find_products`, and `db.forTenant` spans.
- **Auth & Tenant Isolation:** Watch for `401` spikes (e.g., if `BETTER_AUTH_URL` or custom domain audience changed) and confirm `orgId` is present on every `mcp.tool.call` log without any secret/PII leakage.
- **Queues & Workflows:** Check `learn-mcp-step-18-order-imports-dlq`, `learn-mcp-step-18-events-dlq`, and `learn-mcp-step-18-sales-report` for failed/stalled runs.

## 4. Rollback Procedure

If error rate spikes or a client regression is reported:

1. List recent versions:
   ```bash
   npx wrangler versions list --env production
   ```
2. Roll back immediately to the last known good version:
   ```bash
   npx wrangler rollback --env production --message "Rollback due to post-release regression"
   ```
3. Verify `GET /` and `POST /mcp` health on production, then fix the root cause on a branch and send it through the full staging pipeline.
