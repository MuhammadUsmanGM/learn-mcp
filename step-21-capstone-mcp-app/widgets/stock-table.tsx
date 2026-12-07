import { useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { useMcpApp } from "./shared/useMcpApp";

interface InventoryProductRow {
  id: string;
  sku: string;
  name: string;
  category: string;
  unitCostPkr: number;
  qtyOnHand: number;
  reorderPoint: number;
  supplierName: string;
  lowStock: boolean;
}

interface StockTablePayload {
  companyName?: string;
  count: number;
  lowStockOnly?: boolean;
  products: InventoryProductRow[];
}

function StockTableWidget() {
  const { data, error, insets } = useMcpApp<StockTablePayload>("StockroomStockTable");
  const [query, setQuery] = useState("");
  const [onlyLow, setOnlyLow] = useState(false);

  const filtered = useMemo(() => {
    const rows = data?.products ?? [];
    const q = query.trim().toLowerCase();
    return rows.filter((p) => {
      if (onlyLow && !p.lowStock) return false;
      if (!q) return true;
      return (
        p.sku.toLowerCase().includes(q) ||
        p.name.toLowerCase().includes(q) ||
        p.category.toLowerCase().includes(q) ||
        p.supplierName.toLowerCase().includes(q)
      );
    });
  }, [data, query, onlyLow]);

  if (error) {
    return (
      <div className="app-shell" style={{ paddingBottom: Math.max(16, insets.bottom) }}>
        <div className="banner error">{error}</div>
      </div>
    );
  }

  return (
    <div className="app-shell" style={{ paddingBottom: Math.max(16, insets.bottom) }}>
      <div className="header-row">
        <div>
          <h2 className="title">Stockroom Inventory</h2>
          <p className="subtitle">
            {filtered.length} SKU(s) shown{data?.companyName ? ` · ${data.companyName}` : ""}
          </p>
        </div>
      </div>

      <div className="toolbar">
        <input
          className="input"
          type="search"
          placeholder="Filter by SKU, product, or supplier..."
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          style={{ flex: "1 1 200px" }}
        />
        <label style={{ display: "flex", alignItems: "center", gap: "6px", fontSize: "12.5px" }}>
          <input
            type="checkbox"
            checked={onlyLow}
            onChange={(e) => setOnlyLow(e.target.checked)}
          />
          Low stock only
        </label>
      </div>

      {filtered.length === 0 ? (
        <div className="empty-state">No inventory items match this filter.</div>
      ) : (
        <div style={{ overflowX: "auto" }}>
          <table className="table">
            <thead>
              <tr>
                <th>SKU</th>
                <th>Product</th>
                <th>Supplier</th>
                <th style={{ textAlign: "right" }}>On Hand</th>
                <th style={{ textAlign: "right" }}>Reorder At</th>
                <th style={{ textAlign: "right" }}>Unit Cost</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((p) => (
                <tr key={p.id}>
                  <td><code>{p.sku}</code></td>
                  <td>{p.name}</td>
                  <td>{p.supplierName}</td>
                  <td style={{ textAlign: "right", fontWeight: 600 }}>{p.qtyOnHand}</td>
                  <td style={{ textAlign: "right", color: "var(--muted)" }}>{p.reorderPoint}</td>
                  <td style={{ textAlign: "right" }}>
                    PKR {Math.round(p.unitCostPkr).toLocaleString("en-US")}
                  </td>
                  <td>
                    <span
                      style={{
                        background: p.lowStock ? "var(--danger-bg)" : "var(--success-bg)",
                        color: p.lowStock ? "var(--danger-text)" : "var(--success-text)",
                        borderRadius: "999px",
                        padding: "2px 8px",
                        fontSize: "11px",
                        fontWeight: 600,
                      }}
                    >
                      {p.lowStock ? "REORDER" : "OK"}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(<StockTableWidget />);
}
