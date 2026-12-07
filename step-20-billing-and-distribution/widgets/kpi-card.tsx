import { createRoot } from "react-dom/client";
import { useMcpApp } from "./shared/useMcpApp";

interface KpiMetric {
  label: string;
  value: string;
  sublabel?: string;
  tone?: "default" | "success" | "warn";
}

interface SalesKpisPayload {
  periodLabel: string;
  dateFrom?: string | null;
  dateTo?: string | null;
  revenuePkr: number;
  orderCount: number;
  avgOrderValuePkr: number;
  fulfillmentRatePct: number;
  forecastNextQuarterPkr?: number;
  topCustomer?: string | null;
  topProduct?: string | null;
  pendingImports?: number;
  hasDraftOrder?: boolean;
  draftItemCount?: number;
}

function formatPkr(value: number): string {
  return `PKR ${Math.round(value).toLocaleString("en-US")}`;
}

function KpiCardWidget() {
  const { data, error, insets } = useMcpApp<SalesKpisPayload>("StockroomKpiCard");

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
        <div className="empty-state">Waiting for KPI metrics...</div>
      </div>
    );
  }

  const metrics: KpiMetric[] = [
    {
      label: "Total Revenue",
      value: formatPkr(data.revenuePkr ?? 0),
      sublabel: data.periodLabel,
    },
    {
      label: "Orders",
      value: String(data.orderCount ?? 0),
      sublabel: `Avg ${formatPkr(data.avgOrderValuePkr ?? 0)}`,
    },
    {
      label: "Fulfillment Rate",
      value: `${Math.round(data.fulfillmentRatePct ?? 0)}%`,
      sublabel: "Completed vs total",
      tone: (data.fulfillmentRatePct ?? 0) >= 80 ? "success" : "warn",
    },
  ];

  if (typeof data.forecastNextQuarterPkr === "number") {
    metrics.push({
      label: "Next Quarter Forecast",
      value: formatPkr(data.forecastNextQuarterPkr),
      sublabel: "Run-rate projection",
    });
  }

  return (
    <div className="app-shell" style={{ paddingBottom: Math.max(16, insets.bottom) }}>
      <div className="header-row">
        <div>
          <h2 className="title">Sales &amp; Operations KPIs</h2>
          <p className="subtitle">
            {data.periodLabel}
            {data.dateFrom || data.dateTo
              ? ` (${data.dateFrom ?? "start"} to ${data.dateTo ?? "now"})`
              : ""}
          </p>
        </div>
      </div>

      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))",
          gap: "10px",
          marginBottom: "12px",
        }}
      >
        {metrics.map((m) => (
          <div
            key={m.label}
            style={{
              background: "var(--surface)",
              border: "1px solid var(--border)",
              borderRadius: "var(--radius)",
              padding: "10px 12px",
            }}
          >
            <div style={{ fontSize: "11.5px", color: "var(--muted)", marginBottom: "4px" }}>
              {m.label}
            </div>
            <div
              style={{
                fontSize: "17px",
                fontWeight: 700,
                color:
                  m.tone === "success"
                    ? "var(--success-text)"
                    : m.tone === "warn"
                      ? "var(--warn-text)"
                      : "var(--text)",
              }}
            >
              {m.value}
            </div>
            {m.sublabel ? (
              <div style={{ fontSize: "11px", color: "var(--muted)", marginTop: "2px" }}>
                {m.sublabel}
              </div>
            ) : null}
          </div>
        ))}
      </div>

      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          gap: "8px",
          fontSize: "12px",
          color: "var(--muted)",
        }}
      >
        {data.topCustomer ? (
          <span
            style={{
              background: "var(--surface)",
              border: "1px solid var(--border)",
              borderRadius: "999px",
              padding: "4px 10px",
            }}
          >
            Top customer: <strong style={{ color: "var(--text)" }}>{data.topCustomer}</strong>
          </span>
        ) : null}
        {data.topProduct ? (
          <span
            style={{
              background: "var(--surface)",
              border: "1px solid var(--border)",
              borderRadius: "999px",
              padding: "4px 10px",
            }}
          >
            Top product: <strong style={{ color: "var(--text)" }}>{data.topProduct}</strong>
          </span>
        ) : null}
        {typeof data.pendingImports === "number" ? (
          <span
            style={{
              background: "var(--surface)",
              border: "1px solid var(--border)",
              borderRadius: "999px",
              padding: "4px 10px",
            }}
          >
            Pending imports: <strong style={{ color: "var(--text)" }}>{data.pendingImports}</strong>
          </span>
        ) : null}
        {data.hasDraftOrder ? (
          <span
            style={{
              background: "var(--accent-soft)",
              border: "1px solid var(--border)",
              borderRadius: "999px",
              padding: "4px 10px",
              color: "var(--accent)",
            }}
          >
            Active draft: {data.draftItemCount ?? 0} line(s)
          </span>
        ) : null}
      </div>
    </div>
  );
}

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(<KpiCardWidget />);
}
