import { createRoot } from "react-dom/client";
import { useMcpApp } from "./shared/useMcpApp";

interface InvKpiPayload {
  totalSkus: number;
  totalUnitsOnHand: number;
  stockValuationPkr: number;
  lowStockCount: number;
  openPoCount: number;
  openPoSpendPkr: number;
  draftItemCount: number;
}

function InvKpiWidget() {
  const { data, error, insets } = useMcpApp<InvKpiPayload>("StockroomInvKpiCard");

  if (error) {
    return (
      <div className="app-shell" style={{ paddingBottom: Math.max(16, insets.bottom) }}>
        <div className="banner error">{error}</div>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="app-shell" style={{ paddingBottom: Math.max(16, insets.bottom) }}>
        <div className="empty-state">Loading inventory KPIs...</div>
      </div>
    );
  }

  const cards = [
    { label: "Stock Valuation", value: `PKR ${Math.round(data.stockValuationPkr).toLocaleString("en-US")}` },
    { label: "Active SKUs", value: `${data.totalSkus} (${data.totalUnitsOnHand} units)` },
    {
      label: "Low-Stock Alerts",
      value: String(data.lowStockCount),
      tone: data.lowStockCount > 0 ? "danger" : "success",
    },
    {
      label: "Open Purchase Orders",
      value: `${data.openPoCount} (PKR ${Math.round(data.openPoSpendPkr).toLocaleString("en-US")})`,
    },
  ];

  return (
    <div className="app-shell" style={{ paddingBottom: Math.max(16, insets.bottom) }}>
      <div className="header-row">
        <div>
          <h2 className="title">Stockroom Inventory KPIs</h2>
          <p className="subtitle">Live per-company warehouse &amp; purchasing snapshot</p>
        </div>
      </div>

      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))",
          gap: "10px",
        }}
      >
        {cards.map((c) => (
          <div
            key={c.label}
            style={{
              background: "var(--surface)",
              border: "1px solid var(--border)",
              borderRadius: "var(--radius)",
              padding: "10px 12px",
            }}
          >
            <div style={{ fontSize: "11.5px", color: "var(--muted)", marginBottom: "4px" }}>
              {c.label}
            </div>
            <div
              style={{
                fontSize: "16px",
                fontWeight: 700,
                color:
                  c.tone === "danger"
                    ? "var(--danger-text)"
                    : c.tone === "success"
                      ? "var(--success-text)"
                      : "var(--text)",
              }}
            >
              {c.value}
            </div>
          </div>
        ))}
      </div>

      {data.draftItemCount > 0 ? (
        <div style={{ marginTop: "10px", fontSize: "12px", color: "var(--accent)" }}>
          Active PO draft in your session: {data.draftItemCount} line(s) ready to submit.
        </div>
      ) : null}
    </div>
  );
}

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(<InvKpiWidget />);
}
