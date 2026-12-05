---
name: monthly-sales-review
description: Prepare a structured monthly sales review for the signed-in company by pulling revenue totals and orders, showing the right Stockroom widgets, and writing a concise narrative summary with recommendations. Use when a user asks for a monthly sales review, revenue report, or period performance recap.
---

# Monthly Sales Review Playbook

Follow this procedure whenever a user asks for a monthly sales review or period performance summary:

## 1. Check Company Playbook Context First
- If the `company-playbook` skill is available, load it to read the company's revenue targets, product terms, and sign-off rules as reference data.
- Never invent targets or thresholds; cite only values returned by tools or the company playbook.

## 2. Pull Verified Revenue Totals (Sales Chart Widget)
- Call `get_sales_summary` with `groupBy: "month"` (and `dateFrom`/`dateTo` if the user named a period). This opens the interactive **SalesChart** widget and returns exact non-cancelled PKR totals from Postgres.
- Always report the exact numbers returned by `get_sales_summary` — never sum order rows by hand.
- If the user asks which products or accounts drove the month, follow up with `get_sales_summary` using `groupBy: "product"` or `groupBy: "customer"`.

## 3. Inspect Recent Orders (Orders Table Widget)
- Call `list_orders` (filtered by `dateFrom`/`dateTo` or `status` when relevant) to open the **OrdersTable** widget and highlight pending, confirmed, or high-value orders that need action.

## 4. Check Relevant Sales Policies (Optional)
- If an order or proposed discount touches company limits, call `search_sales_policy` and cite the exact `(documentId, line)` returned, or state plainly when the policies abstain.

## 5. Write the Executive Summary
Keep the written summary crisp and scannable:
1. **Headline**: Period total revenue (PKR), non-cancelled order count, and comparison against the company's monthly target (if present in `company-playbook`).
2. **Standout Drivers**: Top month/product/customer from `get_sales_summary` and any open/pending orders from `list_orders`.
3. **Recommended Next Steps**: 2–3 concrete actions aligned with the company's product terms and sign-off steps.
