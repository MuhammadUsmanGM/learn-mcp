Live URL: https://learn-mcp-step-09.muhammadusmangm.workers.dev/mcp

# Step 09 Notes — Generative UI with MCP Apps

## What I Built

- **Self-contained React widget build pipeline (`scripts/build-widgets.ts`, `widgets/shared/useMcpApp.ts`, `widgets/shared/theme.css`):** Bundles React + CSS + `@modelcontextprotocol/ext-apps` into self-contained single-file HTML strings emitted into `src/widgets/generated.ts` (zero external CDN fetches, zero `window.openai` calls, strict empty CSP `connectDomains: []`, `resourceDomains: []`), built automatically before `typecheck`, `test`, and `deploy`.
- **Three `ui://` resources (`mimeType: "text/html;profile=mcp-app"`):**
  - `ui://stockroom/orders-table.html` (`OrdersTable`, linked to `list_orders`): sortable, filterable table of the signed-in company's orders with status badges, PKR totals, cursor pagination via `app.callServerTool("list_orders", ...)`, and row-click follow-up via `app.sendMessage`.
  - `ui://stockroom/sales-chart.html` (`SalesChart`, linked to `get_sales_summary`): KPI strip + responsive SVG bar chart with a live `month` / `product` / `customer` switcher calling `app.callServerTool("get_sales_summary", ...)`.
  - `ui://stockroom/order-form.html` (`OrderForm`, linked to `open_order_form`): loads only the signed-in company's customers and active products via `forTenant`, calculates live PKR totals, and submits directly to `create_order` via `app.callServerTool("create_order", ...)` (which re-verifies the caller's token and tenant on the server).
- **Text fallback & portability:** Every widget-linked tool still returns compact text + `structuredContent` behind the screen so non-UI hosts degrade gracefully. Widgets follow host light/dark theme (`getHostContext().theme` + `onhostcontextchanged`), honor `safeAreaInsets`, and render all untrusted database strings via React JSX (never `innerHTML`).

## Verification

- `npm run build:widgets` + `npm run typecheck` (`wrangler types && tsc`): passed with 0 errors.
- `npm test` (`vitest run` with `remoteBindings: false`): **15 / 15** tests passed (`test/widgets/widgets.spec.ts` 2/2, `test/retrieval/retrieval.spec.ts` 6/6, `test/tenancy/isolation.spec.ts` 7/7).
- `npm run eval:retrieval`: passed 10/10 found-in-top-3 + 2/2 abstentions.
- CI workflow added: `.github/workflows/step-09-ci.yml`.
- Deployed to Cloudflare Workers: `https://learn-mcp-step-09.muhammadusmangm.workers.dev/mcp`.
- Tested in **Claude** (`claude.png` — Sales Revenue Chart widget showing PKR 2,806,500 across 17 orders on shared tier `org_141c6ec930e9`; `claude-2.png` — New Sales Order Form widget with `Faisalabad CashCarry`) and **ChatGPT** (`chatgpt.png` — Sales Orders Table widget with `ENT-2026-002`, `ENT-2026-001`, status badges, and `Load Next Page` on dedicated enterprise tier `org_cecb8f981f90`; `chatgpt-2.png` — Sales Revenue Chart widget showing PKR 6,870,500 across 23 orders; `chatgpt-3.png` — New Sales Order Form widget with `Carrefour Pakistan`).

## In My Words

Stockroom brings simple screens into the chat, so instead of typing codes pick a customer and products from an order form. Teams can also check sales, search products and get cited answers about company policies, with each business's data kept separate.

## Reflection

- **What I learned:** How an MCP tool can open an interactive screen in the chat, using a UI resource that shows the signed-in company's data and lets the user act on it.
- **What was hard and how I got past it:** Getting the widget and the server to work together inside the chat's sandbox, so I sent actions back through tool calls and kept a text answer as a fallback.
- **What I will learn next on my own:** To make widgets accessible and mobile-friendly, and test how they handle errors, empty data and apps that can't show screens.
