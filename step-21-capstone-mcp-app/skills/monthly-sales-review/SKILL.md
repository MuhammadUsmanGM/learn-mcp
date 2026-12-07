---
name: monthly-sales-review
description: Intent-driven sales dashboard playbook for the signed-in company. Maps user questions to the right Stockroom tools and composable MCP Apps widgets (KPI Card, Sales Chart, Orders Table, Order Form, Task Status) and produces a grounded executive narrative.
---

# Intent-Driven Sales Dashboard Playbook

Use the user's intent to select the smallest set of tools and widgets needed:

## 1. Intent-to-Widget Map

| User Intent | Primary Tool(s) | Widget Shown |
| --- | --- | --- |
| "How did we do last quarter?" / executive KPIs | `get_sales_kpis` | `ui://stockroom/kpi-card.html` |
| "Show me last quarter's sales forecast" | `get_sales_kpis` + `get_sales_summary` | `kpi-card` + `sales-chart` |
| "Compare revenue by product or customer" | `get_sales_summary` (`groupBy: "product" \| "customer"`) | `ui://stockroom/sales-chart.html` |
| "Show monthly revenue trends" | `get_sales_summary` (`groupBy: "month"`) | `ui://stockroom/sales-chart.html` |
| "List recent or pending orders" | `list_orders` | `ui://stockroom/orders-table.html` |
| "Place / draft a new order" | `open_order_form` / `add_to_draft` | `ui://stockroom/order-form.html` |
| "Pending imports and my draft order" | `get_sales_kpis` + `get_import_status` / `get_draft_order` | `kpi-card` |
| "Generate a background monthly sales report" | `start_sales_report` / `get_report_status` | `ui://stockroom/task-status.html` |
| "Check return or discount policy" | `search_sales_policy` | Cited text (or abstain) |
| "Find cold-chain / catalog products" | `find_products` | Cited product list |

## 2. Rules for Grounded Dashboard Answers

- If `company-playbook` is available, load it first for company targets and sign-off thresholds.
- Never sum raw order rows by hand; use `get_sales_kpis` or `get_sales_summary` server-side totals.
- Never invent product names, SKUs, or policy rules; cite `(documentId, line)` or abstain plainly.
- Keep responses concise: headline metrics, standout drivers, and 2–3 next steps.
