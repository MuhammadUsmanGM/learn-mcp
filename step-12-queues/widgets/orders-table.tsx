import { useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { useMcpApp } from "./shared/useMcpApp";

interface OrderRow {
  orderId: string;
  orderDate: string;
  customerId: string;
  customerName: string;
  status: string;
  lineCount: number;
  totalPkr: number;
}

interface OrdersPayload {
  orders: OrderRow[];
  count: number;
  nextCursor: string | null;
}

function OrdersTableWidget() {
  const { data, setData, error, setError, insets, callServerTool, sendMessage } =
    useMcpApp<OrdersPayload>("StockroomOrdersTable");

  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [search, setSearch] = useState<string>("");
  const [sortBy, setSortBy] = useState<"date" | "total">("date");
  const [loadingMore, setLoadingMore] = useState(false);

  const orders = data?.orders ?? [];

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return orders
      .filter((o) => statusFilter === "all" || o.status === statusFilter)
      .filter(
        (o) =>
          !q ||
          o.orderId.toLowerCase().includes(q) ||
          o.customerName.toLowerCase().includes(q) ||
          o.customerId.toLowerCase().includes(q)
      )
      .sort((a, b) =>
        sortBy === "total"
          ? b.totalPkr - a.totalPkr
          : b.orderDate.localeCompare(a.orderDate)
      );
  }, [orders, statusFilter, search, sortBy]);

  const totalValue = useMemo(
    () => filtered.reduce((sum, o) => sum + o.totalPkr, 0),
    [filtered]
  );

  async function handleLoadMore() {
    if (!data?.nextCursor || loadingMore) return;
    setLoadingMore(true);
    setError(null);
    const res = await callServerTool<OrdersPayload>("list_orders", {
      cursor: data.nextCursor,
    });
    setLoadingMore(false);

    if (!res.ok) {
      setError(res.error);
      return;
    }
    if (res.data?.orders) {
      const seen = new Set(orders.map((o) => o.orderId));
      const merged = [
        ...orders,
        ...res.data.orders.filter((o) => !seen.has(o.orderId)),
      ];
      setData({
        orders: merged,
        count: merged.length,
        nextCursor: res.data.nextCursor ?? null,
      });
    }
  }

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
          <h1 className="title">Sales Orders</h1>
          <p className="subtitle">
            {filtered.length} shown · PKR {totalValue.toLocaleString("en-US")}
          </p>
        </div>
        <div className="toolbar" style={{ marginBottom: 0 }}>
          <input
            className="input"
            type="search"
            placeholder="Filter order or customer..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="Filter orders"
          />
          <select
            className="select"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            aria-label="Filter by status"
          >
            <option value="all">All statuses</option>
            <option value="pending">Pending</option>
            <option value="confirmed">Confirmed</option>
            <option value="shipped">Shipped</option>
            <option value="delivered">Delivered</option>
            <option value="cancelled">Cancelled</option>
          </select>
          <button
            type="button"
            className="btn"
            onClick={() => setSortBy(sortBy === "date" ? "total" : "date")}
          >
            Sort: {sortBy === "date" ? "Date" : "Total"}
          </button>
        </div>
      </div>

      {error && <div className="banner banner-error">{error}</div>}

      {!data ? (
        <div className="card empty-state">Waiting for orders...</div>
      ) : filtered.length === 0 ? (
        <div className="card empty-state">No orders match the current filter.</div>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Order</th>
                <th>Date</th>
                <th>Customer</th>
                <th>Status</th>
                <th className="num">Items</th>
                <th className="num">Total (PKR)</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((o) => (
                <tr
                  key={o.orderId}
                  className="clickable"
                  onClick={() =>
                    sendMessage(
                      `Summarize order ${o.orderId} for ${o.customerName} (${o.status}, PKR ${o.totalPkr.toLocaleString("en-US")}).`
                    )
                  }
                >
                  <td>
                    <strong>{o.orderId}</strong>
                  </td>
                  <td>{o.orderDate}</td>
                  <td>{o.customerName}</td>
                  <td>
                    <span className={`badge badge-${o.status}`}>{o.status}</span>
                  </td>
                  <td className="num">{o.lineCount}</td>
                  <td className="num">{o.totalPkr.toLocaleString("en-US")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {data?.nextCursor && (
        <div className="footer-row">
          <span className="subtitle">More orders available</span>
          <button
            type="button"
            className="btn btn-primary"
            disabled={loadingMore}
            onClick={handleLoadMore}
          >
            {loadingMore ? "Loading..." : "Load Next Page"}
          </button>
        </div>
      )}
    </div>
  );
}

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(<OrdersTableWidget />);
}
