import { useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { useMcpApp } from "./shared/useMcpApp";

type GroupBy = "month" | "product" | "customer";

interface SalesSummaryRow {
  label?: string;
  month?: string;
  productName?: string;
  product_name?: string;
  productId?: string;
  sku?: string;
  customerName?: string;
  customer_name?: string;
  customerId?: string;
  customer_id?: string;
  orderCount?: number;
  order_count?: number;
  unitsSold?: number;
  units_sold?: number;
  revenuePkr?: number;
  revenue_pkr?: number;
}

interface SalesSummaryPayload {
  groupBy: GroupBy;
  dateFrom?: string | null;
  dateTo?: string | null;
  rowCount: number;
  rows: SalesSummaryRow[];
}

function getRowLabel(row: SalesSummaryRow): string {
  return (
    row.label ??
    row.month ??
    row.product_name ??
    row.productName ??
    row.customer_name ??
    row.customerName ??
    row.sku ??
    row.productId ??
    row.customer_id ??
    row.customerId ??
    "Unknown"
  );
}

function SalesChartWidget() {
  const { data, setData, error, setError, insets, callServerTool } =
    useMcpApp<SalesSummaryPayload>("StockroomSalesChart");
  const [loadingGroup, setLoadingGroup] = useState<GroupBy | null>(null);

  const rows = useMemo(() => {
    const raw = data?.rows ?? [];
    return raw.map((r) => ({
      label: getRowLabel(r),
      revenuePkr: Number(r.revenue_pkr ?? r.revenuePkr ?? 0),
      orderCount: Number(r.order_count ?? r.orderCount ?? 0),
      unitsSold: Number(r.units_sold ?? r.unitsSold ?? 0),
    }));
  }, [data]);

  const totals = useMemo(
    () =>
      rows.reduce(
        (acc, r) => ({
          revenuePkr: acc.revenuePkr + r.revenuePkr,
          orderCount: acc.orderCount + r.orderCount,
          unitsSold: acc.unitsSold + r.unitsSold,
        }),
        { revenuePkr: 0, orderCount: 0, unitsSold: 0 }
      ),
    [rows]
  );

  const maxRevenue = useMemo(
    () => Math.max(1, ...rows.map((r) => r.revenuePkr)),
    [rows]
  );

  async function switchGroup(groupBy: GroupBy) {
    if (loadingGroup || data?.groupBy === groupBy) return;
    setLoadingGroup(groupBy);
    setError(null);
    const args: Record<string, unknown> = { groupBy };
    if (data?.dateFrom) args.dateFrom = data.dateFrom;
    if (data?.dateTo) args.dateTo = data.dateTo;

    const res = await callServerTool<SalesSummaryPayload>(
      "get_sales_summary",
      args
    );
    setLoadingGroup(null);

    if (!res.ok) {
      setError(res.error);
      return;
    }
    if (res.data) {
      setData(res.data);
    }
  }

  const barHeight = 28;
  const rowGap = 10;
  const chartHeight = Math.max(80, rows.length * (barHeight + rowGap) + 8);

  return (
    <div
      className="app-shell"
      style={{
        paddingTop: 14 + insets.top,
        paddingRight: 16 + insets.right,
        paddingBottom: 16 + insets.bottom,
        paddingLeft: 16 + insets.left,
      }}
    >
      <div className="header-row">
        <div>
          <h1 className="title">Sales Revenue Chart</h1>
          <p className="subtitle">
            Grouped by {data?.groupBy ?? "month"}
            {data?.dateFrom || data?.dateTo
              ? ` · ${data?.dateFrom ?? "start"} to ${data?.dateTo ?? "today"}`
              : ""}
          </p>
        </div>
        <div className="toolbar" style={{ marginBottom: 0 }}>
          {(["month", "product", "customer"] as const).map((g) => (
            <button
              key={g}
              type="button"
              className={`btn ${data?.groupBy === g ? "btn-tab-active" : ""}`}
              disabled={loadingGroup !== null}
              onClick={() => switchGroup(g)}
            >
              {loadingGroup === g ? "..." : g[0].toUpperCase() + g.slice(1)}
            </button>
          ))}
        </div>
      </div>

      {error && <div className="banner banner-error">{error}</div>}

      {!data ? (
        <div className="card empty-state">Waiting for sales summary...</div>
      ) : rows.length === 0 ? (
        <div className="card empty-state">No sales recorded for this range.</div>
      ) : (
        <>
          <div className="kpi-grid">
            <div className="card">
              <div className="kpi-label">Total Revenue</div>
              <div className="kpi-value">
                PKR {totals.revenuePkr.toLocaleString("en-US")}
              </div>
            </div>
            <div className="card">
              <div className="kpi-label">Orders</div>
              <div className="kpi-value">{totals.orderCount}</div>
            </div>
            <div className="card">
              <div className="kpi-label">Units Sold</div>
              <div className="kpi-value">
                {totals.unitsSold.toLocaleString("en-US")}
              </div>
            </div>
          </div>

          <div className="card">
            <svg
              viewBox={`0 0 640 ${chartHeight}`}
              width="100%"
              height={chartHeight}
              role="img"
              aria-label={`Sales revenue bar chart grouped by ${data.groupBy}`}
            >
              {rows.map((r, i) => {
                const y = i * (barHeight + rowGap) + 4;
                const barWidth = Math.max(4, (r.revenuePkr / maxRevenue) * 320);
                const truncated =
                  r.label.length > 22 ? `${r.label.slice(0, 21)}…` : r.label;
                return (
                  <g key={`${r.label}-${i}`} transform={`translate(0, ${y})`}>
                    <text
                      x={0}
                      y={barHeight / 2 + 4}
                      fill="currentColor"
                      fontSize="12"
                      fontWeight="500"
                    >
                      {truncated}
                    </text>
                    <rect
                      x={175}
                      y={2}
                      width={320}
                      height={barHeight - 4}
                      rx={6}
                      fill="var(--border)"
                      opacity={0.35}
                    />
                    <rect
                      x={175}
                      y={2}
                      width={barWidth}
                      height={barHeight - 4}
                      rx={6}
                      fill="var(--accent)"
                    />
                    <text
                      x={505}
                      y={barHeight / 2 + 4}
                      fill="currentColor"
                      fontSize="12"
                      fontWeight="600"
                    >
                      PKR {r.revenuePkr.toLocaleString("en-US")}
                    </text>
                  </g>
                );
              })}
            </svg>
          </div>
        </>
      )}
    </div>
  );
}

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(<SalesChartWidget />);
}
