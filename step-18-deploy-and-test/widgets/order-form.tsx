import { type FormEvent, useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { useMcpApp } from "./shared/useMcpApp";

interface FormCustomer {
  id: string;
  name: string;
  city: string;
}

interface FormProduct {
  id: string;
  sku: string;
  name: string;
  catalogPricePkr: number;
}

interface OrderFormPayload {
  customers: FormCustomer[];
  products: FormProduct[];
  defaultCustomerId?: string;
}

interface LineDraft {
  productId: string;
  quantity: number;
}

interface CreatedOrderResponse {
  order?: {
    orderId: string;
    customerName: string;
    totalPkr: number;
    status: string;
  };
}

function OrderFormWidget() {
  const { data, error, setError, insets, callServerTool, sendMessage } =
    useMcpApp<OrderFormPayload>("StockroomOrderForm");

  const [customerId, setCustomerId] = useState<string>("");
  const [notes, setNotes] = useState<string>("");
  const [lines, setLines] = useState<LineDraft[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [createdOrder, setCreatedOrder] = useState<
    CreatedOrderResponse["order"] | null
  >(null);

  useEffect(() => {
    if (!data) return;
    if (!customerId && data.customers.length > 0) {
      setCustomerId(data.defaultCustomerId ?? data.customers[0].id);
    }
    if (lines.length === 0 && data.products.length > 0) {
      setLines([{ productId: data.products[0].id, quantity: 1 }]);
    }
  }, [data, customerId, lines.length]);

  const productMap = useMemo(() => {
    const map = new Map<string, FormProduct>();
    for (const p of data?.products ?? []) {
      map.set(p.id, p);
    }
    return map;
  }, [data]);

  const estimatedTotal = useMemo(
    () =>
      lines.reduce((sum, line) => {
        const prod = productMap.get(line.productId);
        return sum + (prod ? prod.catalogPricePkr * line.quantity : 0);
      }, 0),
    [lines, productMap]
  );

  function addLine() {
    if (!data || data.products.length === 0) return;
    setLines((prev) => [
      ...prev,
      { productId: data.products[0].id, quantity: 1 },
    ]);
  }

  function removeLine(idx: number) {
    setLines((prev) => prev.filter((_, i) => i !== idx));
  }

  function updateLine(idx: number, patch: Partial<LineDraft>) {
    setLines((prev) =>
      prev.map((row, i) => (i === idx ? { ...row, ...patch } : row))
    );
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!customerId || lines.length === 0 || submitting) return;

    setSubmitting(true);
    setError(null);
    setCreatedOrder(null);

    const res = await callServerTool<CreatedOrderResponse>("create_order", {
      customerId,
      ...(notes.trim() ? { notes: notes.trim() } : {}),
      items: lines.map((l) => ({
        productId: l.productId,
        quantity: Number(l.quantity),
      })),
    });

    setSubmitting(false);

    if (!res.ok) {
      setError(res.error);
      return;
    }

    if (res.data?.order) {
      setCreatedOrder(res.data.order);
      setNotes("");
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
          <h1 className="title">New Sales Order</h1>
          <p className="subtitle">
            Submits directly to create_order for your signed-in company
          </p>
        </div>
      </div>

      {error && <div className="banner banner-error">{error}</div>}

      {createdOrder && (
        <div className="banner banner-success">
          <strong>Order {createdOrder.orderId} created</strong> for{" "}
          {createdOrder.customerName} · PKR{" "}
          {createdOrder.totalPkr.toLocaleString("en-US")} ({createdOrder.status})
          <div style={{ marginTop: 8 }}>
            <button
              type="button"
              className="btn"
              onClick={() =>
                sendMessage(
                  `I just created order ${createdOrder.orderId} for ${createdOrder.customerName} (PKR ${createdOrder.totalPkr.toLocaleString("en-US")}).`
                )
              }
            >
              Share confirmation in chat
            </button>
          </div>
        </div>
      )}

      {!data ? (
        <div className="card empty-state">Loading company catalog...</div>
      ) : data.customers.length === 0 || data.products.length === 0 ? (
        <div className="card empty-state">
          No customers or active products found for your company.
        </div>
      ) : (
        <form className="card form-grid" onSubmit={handleSubmit}>
          <div>
            <label className="field-label" htmlFor="customer-select">
              Customer
            </label>
            <select
              id="customer-select"
              className="select"
              style={{ width: "100%" }}
              value={customerId}
              onChange={(e) => setCustomerId(e.target.value)}
            >
              {data.customers.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} ({c.id}) — {c.city}
                </option>
              ))}
            </select>
          </div>

          <div>
            <div className="header-row" style={{ marginBottom: 6 }}>
              <span className="field-label" style={{ marginBottom: 0 }}>
                Line Items
              </span>
              <button type="button" className="btn" onClick={addLine}>
                + Add Item
              </button>
            </div>
            <div className="form-grid" style={{ gap: 8 }}>
              {lines.map((line, idx) => (
                <div key={idx} className="line-row">
                  <select
                    className="select"
                    value={line.productId}
                    onChange={(e) =>
                      updateLine(idx, { productId: e.target.value })
                    }
                    aria-label={`Product for line ${idx + 1}`}
                  >
                    {data.products.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} ({p.sku}) — PKR{" "}
                        {p.catalogPricePkr.toLocaleString("en-US")}
                      </option>
                    ))}
                  </select>
                  <input
                    className="input num"
                    type="number"
                    min={1}
                    max={10000}
                    value={line.quantity}
                    onChange={(e) =>
                      updateLine(idx, {
                        quantity: Math.max(1, Number(e.target.value) || 1),
                      })
                    }
                    aria-label={`Quantity for line ${idx + 1}`}
                  />
                  <button
                    type="button"
                    className="btn"
                    disabled={lines.length === 1}
                    onClick={() => removeLine(idx)}
                  >
                    Remove
                  </button>
                </div>
              ))}
            </div>
          </div>

          <div>
            <label className="field-label" htmlFor="order-notes">
              Notes (optional)
            </label>
            <input
              id="order-notes"
              className="input"
              style={{ width: "100%" }}
              type="text"
              maxLength={250}
              placeholder="Delivery instructions or PO reference"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
            />
          </div>

          <div className="footer-row" style={{ marginTop: 4 }}>
            <div>
              <div className="kpi-label">Estimated Total</div>
              <div className="kpi-value">
                PKR {estimatedTotal.toLocaleString("en-US")}
              </div>
            </div>
            <button
              type="submit"
              className="btn btn-primary"
              disabled={submitting}
            >
              {submitting ? "Creating..." : "Create Order"}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(<OrderFormWidget />);
}
