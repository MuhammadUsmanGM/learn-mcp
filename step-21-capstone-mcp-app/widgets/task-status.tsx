import { useState } from "react";
import { createRoot } from "react-dom/client";
import { useMcpApp } from "./shared/useMcpApp";

interface MonthRow {
  month: string;
  orderCount: number;
  revenuePkr: number;
}

interface ProductRow {
  sku: string;
  productName: string;
  unitsSold: number;
  revenuePkr: number;
}

interface CustomerRow {
  customerId: string;
  customerName: string;
  orderCount: number;
  revenuePkr: number;
}

interface TaskStatusPayload {
  runId: string;
  year: number;
  months?: number;
  status: string;
  currentStep?: string;
  progressPercent?: number;
  progressMessage?: string | null;
  refusalReason?: string | null;
  errorMessage?: string | null;
  summary?: {
    totalOrders: number;
    totalRevenuePkr: number;
    byMonth: MonthRow[];
    byProduct: ProductRow[];
    byCustomer: CustomerRow[];
  } | null;
}

function TaskStatusWidget() {
  const { data, setData, error, setError, insets, callServerTool } =
    useMcpApp<TaskStatusPayload>("StockroomTaskStatus");
  const [refreshing, setRefreshing] = useState(false);

  const progress = Math.min(100, Math.max(0, data?.progressPercent ?? (data?.status === "published" ? 100 : 10)));
  const isTerminal =
    data?.status === "published" ||
    data?.status === "failed" ||
    data?.status === "refused" ||
    data?.status === "cancelled";

  async function handleRefresh() {
    if (!data?.runId || refreshing) return;
    setRefreshing(true);
    setError(null);
    try {
      const res = await callServerTool<TaskStatusPayload>("get_report_status", {
        runId: data.runId,
      });
      if (res) {
        setData(res);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not refresh task status.");
    } finally {
      setRefreshing(false);
    }
  }

  return (
    <div
      className="card"
      style={{
        paddingTop: insets.top,
        paddingRight: insets.right,
        paddingBottom: insets.bottom,
        paddingLeft: insets.left,
      }}
    >
      <div className="row" style={{ justifyContent: "space-between", alignItems: "center" }}>
        <div>
          <h2 style={{ margin: 0 }}>Sales Report Task</h2>
          <p className="muted" style={{ margin: "4px 0 0" }}>
            {data?.runId ?? "Waiting for task..."} · {data?.year ?? 2026} ({data?.months ?? 12} mo)
          </p>
        </div>
        <div className="row" style={{ gap: 8, alignItems: "center" }}>
          <span className="badge">{data?.status ?? "queued"}</span>
          {!isTerminal && data?.runId && (
            <button onClick={handleRefresh} disabled={refreshing}>
              {refreshing ? "Refreshing..." : "Refresh"}
            </button>
          )}
        </div>
      </div>

      <div style={{ marginTop: 14 }}>
        <div
          style={{
            height: 8,
            borderRadius: 999,
            background: "rgba(128, 128, 128, 0.2)",
            overflow: "hidden",
          }}
        >
          <div
            style={{
              width: `${progress}%`,
              height: "100%",
              background:
                data?.status === "failed" || data?.status === "refused" || data?.status === "cancelled"
                  ? "#dc2626"
                  : "#16a34a",
              transition: "width 0.25s ease",
            }}
          />
        </div>
        <p className="muted" style={{ marginTop: 6, fontSize: 12 }}>
          {progress}% — {data?.refusalReason ?? data?.errorMessage ?? data?.progressMessage ?? data?.currentStep ?? "Queued"}
        </p>
      </div>

      {error && (
        <p style={{ color: "#dc2626", marginTop: 8, fontSize: 13 }}>{error}</p>
      )}

      {data?.summary && (
        <div style={{ marginTop: 16 }}>
          <div className="row" style={{ gap: 12 }}>
            <div className="card" style={{ flex: 1 }}>
              <div className="muted" style={{ fontSize: 12 }}>Total Orders</div>
              <div style={{ fontSize: 20, fontWeight: 600 }}>
                {data.summary.totalOrders.toLocaleString("en-US")}
              </div>
            </div>
            <div className="card" style={{ flex: 1 }}>
              <div className="muted" style={{ fontSize: 12 }}>Total Revenue</div>
              <div style={{ fontSize: 20, fontWeight: 600 }}>
                PKR {data.summary.totalRevenuePkr.toLocaleString("en-US")}
              </div>
            </div>
          </div>

          {data.summary.byProduct.length > 0 && (
            <div style={{ marginTop: 12 }}>
              <h3 style={{ margin: "0 0 6px" }}>Top Products</h3>
              <table>
                <thead>
                  <tr>
                    <th>SKU</th>
                    <th>Product</th>
                    <th>Units</th>
                    <th>Revenue (PKR)</th>
                  </tr>
                </thead>
                <tbody>
                  {data.summary.byProduct.slice(0, 5).map((p) => (
                    <tr key={p.sku}>
                      <td>{p.sku}</td>
                      <td>{p.productName}</td>
                      <td>{p.unitsSold}</td>
                      <td>{p.revenuePkr.toLocaleString("en-US")}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(<TaskStatusWidget />);
}
