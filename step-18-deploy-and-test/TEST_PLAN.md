# Cross-Client Manual Test Plan — `learn-mcp-step-18`

Run this checklist against **staging** (`https://learn-mcp-step-18-staging.q19071251.workers.dev/mcp`) before promoting, and against **production** (`https://learn-mcp-step-18.q19071251.workers.dev/mcp`) after each release.

## 1. Pre-flight (Server & Auth)

- [x] `GET /` returns `200 OK` with `"server": "learn-mcp-step-18"`, `"authEnabled": true`, `"multiTenant": true`.
- [x] Unauthenticated `POST /mcp` returns `401` with `WWW-Authenticate` pointing to `/.well-known/oauth-protected-resource`.
- [x] OAuth sign-in (`/sign-in` -> `/consent`) lists the user's companies and binds the chosen `orgId` into the token.

## 2. claude.ai (Web)

- [x] **Connect & OAuth:** Add custom connector URL `https://learn-mcp-step-18.q19071251.workers.dev/mcp`, complete OAuth login and company consent.
- [x] **Read-only query + Widget:** Ask *"Show me our sales summary for the last 30 days."* -> Calls `get_sales_summary` and renders the Sales Revenue Chart widget (`ui://stockroom/sales-chart.html`).
- [x] **Semantic search + Citations:** Ask *"What is our policy on keeping vaccines cold?"* -> Calls `find_products` / `search_policies` and cites document + line (or abstains if below threshold).
- [x] **Order / Draft + Elicitation:** Ask *"Create a draft order for 5 units of Cold-Chain Box and submit it."* -> Triggers confirmation / elicitation before irreversible write.
- [x] **Background Workflow / Task:** Ask *"Generate a monthly sales report in the background."* -> Starts `SalesReportWorkflow` / Task and returns status.
- [ ] **Skills over MCP:** Verify shared `monthly-sales-review` and per-company `company-playbook` are listed and scoped to the signed-in company.
- [ ] **Tenant isolation:** Switch/sign in as a second company and confirm zero cross-tenant orders, settings, or playbooks appear.

## 3. Claude Desktop

- [x] **Connect & OAuth:** Connect `https://learn-mcp-step-18.q19071251.workers.dev/mcp` in Claude Desktop Connectors (or MCP config), complete OAuth.
- [x] **Read-only query + Widget:** Run `get_sales_summary` -> Sales Revenue Chart widget renders cleanly in desktop host theme (light & dark).
- [x] **Paginated list & detail:** Ask *"List our recent orders."* -> Calls `list_orders` with pagination cursor and small payload.
- [x] **Destructive / Write guard:** Attempt a write/delete action -> Confirms via elicitation or two-call fallback; refuses cross-tenant `requestState`.

## 4. ChatGPT (Custom MCP Server)

- [x] **Connect & OAuth:** Add custom MCP server in ChatGPT Plugins / Developer Mode (`https://learn-mcp-step-18.q19071251.workers.dev/mcp`) and authorize.
- [x] **Tool selection & structured output:** Ask *"Show me our sales summary"* -> Calls `get_sales_summary` and displays structured data / widget fallback cleanly.
- [x] **Semantic search:** Ask *"Search our policies for keeping vaccines cold"* -> Calls `find_products` / `search_policies` and returns cited passages.
- [x] **Confirmation fallback:** Trigger a state-changing tool -> If host does not support form elicitation, verify the two-call confirmation fallback completes cleanly.
- [x] **Error handling:** Trigger an invalid/missing product query -> Server returns a clear, recoverable message without crashing.
