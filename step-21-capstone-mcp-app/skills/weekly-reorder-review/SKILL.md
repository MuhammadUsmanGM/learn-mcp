---
name: weekly-reorder-review
description: Guide a stockroom manager through a weekly low-stock and reorder review for their company, picking the right Stockroom Inventory widget (Stock Table, Inventory KPI Card, Reorder Form, or PO Card) and citing supplier terms before creating purchase orders.
---

# Weekly Reorder Review Playbook

1. **Check Inventory KPIs (`get_inventory_kpis`)**: Opens `ui://stockroom-inv/inv-kpi-card.html` with stock valuation, low-stock count, open POs, and active PO draft count.
2. **Inspect Low-Stock SKUs (`list_inventory_products`)**: Pass `lowStockOnly: true` to open `ui://stockroom-inv/stock-table.html` showing SKUs below `reorder_point`.
3. **Check Supplier Terms (`search_supplier_policies`)**: Before proposing an order, cite exact `(documentId, line)` for lead times, minimum order quantities, or cold-chain damage rules — or abstain if undocumented.
4. **Draft or Open Reorder Form (`open_reorder_form` / `add_to_po_draft`)**: Use `open_reorder_form` (`ui://stockroom-inv/reorder-form.html`) or `add_to_po_draft` (persisted in the user's `UserState` Durable Object).
5. **Confirm & Submit PO (`create_purchase_order`)**: Always require explicit confirmation (`confirmToken`) before creating a purchase order.
6. **Fallback**: If a client does not support Skills over MCP, call `get_reorder_playbook` directly.
