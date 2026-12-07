import { createRoot } from "react-dom/client";
import { useMcpApp } from "./shared/useMcpApp";

interface PurchaseOrderRow {
  id: string;
  supplierName: string;
  status: string;
  itemCount: number;
  totalCostPkr: number;
  createdAt: string;
  notes?: string | null;
}

interface PoCardPayload {
  count: number;
  purchaseOrders: PurchaseOrderRow[];
}

function PoCardWidget() {
  const { data, error, insets } = useMcpApp<PoCardPayload>("StockroomPoCard");

  if (error) {
    return (
      <div className="app-shell" style={{ paddingBottom: Math.max(16, insets.bottom) }}>
        <div className="banner error">{error}</div>
      </div>
    );
  }

  const orders = data?.purchaseOrders ?? [];

  return (
    <div className="app-shell" style={{ paddingBottom: Math.max(16, insets.bottom) }}>
      <div className="header-row">
        <div>
          <h2 className="title">Purchase Orders</h2>
          <p className="subtitle">{orders.length} purchase order(s) for your company</p>
        </div>
      </div>

      {orders.length === 0 ? (
        <div className="empty-state">No purchase orders found.</div>
      ) : (
        <div style={{ display: "grid", gap: "10px" }}>
          {orders.map((po) => (
            <div
              key={po.id}
              style={{
                background: "var(--surface)",
                border: "1px solid var(--border)",
                borderRadius: "var(--radius)",
                padding: "10px 12px",
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                gap: "12px",
              }}
            >
              <div>
                <div style={{ fontWeight: 650 }}>
                  <code>{po.id}</code> · {po.supplierName}
                </div>
                <div style={{ fontSize: "12px", color: "var(--muted)", marginTop: "2px" }}>
                  {po.itemCount} line(s) · Created {po.createdAt.slice(0, 10)}
                </div>
                {po.notes ? (
                  <div style={{ fontSize: "11.5px", color: "var(--muted)", marginTop: "3px" }}>
                    {po.notes}
                  </div>
                ) : null}
              </div>
              <div style={{ textAlign: "right" }}>
                <div style={{ fontWeight: 700 }}>
                  PKR {Math.round(po.totalCostPkr).toLocaleString("en-US")}
                </div>
                <span
                  style={{
                    display: "inline-block",
                    marginTop: "4px",
                    background:
                      po.status === "received" ? "var(--success-bg)" : "var(--warn-bg)",
                    color:
                      po.status === "received" ? "var(--success-text)" : "var(--warn-text)",
                    borderRadius: "999px",
                    padding: "2px 8px",
                    fontSize: "11px",
                    fontWeight: 600,
                  }}
                >
                  {po.status.toUpperCase()}
                </span>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(<PoCardWidget />);
}
