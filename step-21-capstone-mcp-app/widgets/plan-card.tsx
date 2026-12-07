import { createRoot } from "react-dom/client";
import { useMcpApp } from "./shared/useMcpApp";

interface PlanWidgetPayload {
  planId: "free" | "pro" | "team";
  planName: string;
  status: string;
  monthKey: string;
  usedCalls: number;
  limitCalls: number;
  remainingCalls: number;
  usedReports: number;
  limitReports: number;
  upgradeNote?: string | null;
}

function PlanCardWidget() {
  const { data, error, insets } = useMcpApp<PlanWidgetPayload>("StockroomPlanCard");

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
        <div className="empty-state">Loading plan and monthly usage...</div>
      </div>
    );
  }

  const pct =
    data.limitCalls > 0
      ? Math.min(100, Math.round((data.usedCalls / data.limitCalls) * 100))
      : 100;

  return (
    <div className="app-shell" style={{ paddingBottom: Math.max(16, insets.bottom) }}>
      <div className="header-row">
        <div>
          <h2 className="title">Stockroom Plan: {data.planName}</h2>
          <p className="subtitle">
            Billing period {data.monthKey} · Status: {data.status}
          </p>
        </div>
        <span
          style={{
            background:
              data.status === "active" ? "var(--success-bg)" : "var(--warn-bg)",
            color:
              data.status === "active" ? "var(--success-text)" : "var(--warn-text)",
            borderRadius: "999px",
            padding: "4px 10px",
            fontSize: "12px",
            fontWeight: 600,
          }}
        >
          {data.planId.toUpperCase()}
        </span>
      </div>

      <div
        style={{
          background: "var(--surface)",
          border: "1px solid var(--border)",
          borderRadius: "var(--radius)",
          padding: "12px",
          marginBottom: "10px",
        }}
      >
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            fontSize: "12.5px",
            marginBottom: "6px",
          }}
        >
          <span>Monthly tool calls</span>
          <strong>
            {data.usedCalls} / {data.limitCalls} ({data.remainingCalls} left)
          </strong>
        </div>
        <div
          style={{
            height: "8px",
            background: "var(--border)",
            borderRadius: "999px",
            overflow: "hidden",
          }}
        >
          <div
            style={{
              width: `${pct}%`,
              height: "100%",
              background: pct >= 90 ? "var(--danger-text)" : "var(--accent)",
            }}
          />
        </div>
        <div style={{ fontSize: "11.5px", color: "var(--muted)", marginTop: "8px" }}>
          Monthly reports: {data.usedReports} / {data.limitReports}
        </div>
      </div>

      {data.upgradeNote ? (
        <div style={{ fontSize: "12px", color: "var(--muted)" }}>{data.upgradeNote}</div>
      ) : null}
    </div>
  );
}

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(<PlanCardWidget />);
}
