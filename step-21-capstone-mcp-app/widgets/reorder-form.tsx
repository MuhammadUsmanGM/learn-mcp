import { useState } from "react";
import { createRoot } from "react-dom/client";
import { useMcpApp } from "./shared/useMcpApp";

interface ReorderFormPayload {
  suppliers: Array<{ id: string; name: string; leadTimeDays: number }>;
  products: Array<{ id: string; sku: string; name: string; unitCostPkr: number; preferredSupplierId: string }>;
  suggestedProductId?: string;
  suggestedQuantity?: number;
}

function ReorderFormWidget() {
  const { data, error, setError, insets, callServerTool } =
    useMcpApp<ReorderFormPayload>("StockroomReorderForm");
  const [supplierId, setSupplierId] = useState("");
  const [productId, setProductId] = useState("");
  const [quantity, setQuantity] = useState(25);
  const [notes, setNotes] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  if (error) {
    return (
      <div className="app-shell" style={{ paddingBottom: Math.max(16, insets.bottom) }}>
        <div className="banner error">{error}</div>
      </div>
    );
  }

  const suppliers = data?.suppliers ?? [];
  const products = data?.products ?? [];
  const activeProductId = productId || data?.suggestedProductId || products[0]?.id || "";
  const activeProduct = products.find((p) => p.id === activeProductId);
  const activeSupplierId =
    supplierId || activeProduct?.preferredSupplierId || suppliers[0]?.id || "";

  async function submitDraft() {
    if (!activeProductId || !activeSupplierId || submitting) return;
    setSubmitting(true);
    setError(null);
    setStatusMsg(null);
    const res = await callServerTool("add_to_po_draft", {
      supplierId: activeSupplierId,
      productId: activeProductId,
      quantity,
      notes: notes || undefined,
    });
    setSubmitting(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setStatusMsg(`Added ${quantity} units of ${activeProduct?.sku ?? activeProductId} to your PO draft.`);
  }

  return (
    <div className="app-shell" style={{ paddingBottom: Math.max(16, insets.bottom) }}>
      <div className="header-row">
        <div>
          <h2 className="title">Reorder / Purchase Order Form</h2>
          <p className="subtitle">Add items to your company-scoped purchase order draft</p>
        </div>
      </div>

      {statusMsg ? (
        <div className="banner success" style={{ marginBottom: "10px" }}>
          {statusMsg}
        </div>
      ) : null}

      <div style={{ display: "grid", gap: "10px" }}>
        <label style={{ display: "grid", gap: "4px", fontSize: "12.5px" }}>
          Supplier
          <select
            className="select"
            value={activeSupplierId}
            onChange={(e) => setSupplierId(e.target.value)}
          >
            {suppliers.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name} ({s.leadTimeDays}d lead)
              </option>
            ))}
          </select>
        </label>

        <label style={{ display: "grid", gap: "4px", fontSize: "12.5px" }}>
          Product
          <select
            className="select"
            value={activeProductId}
            onChange={(e) => setProductId(e.target.value)}
          >
            {products.map((p) => (
              <option key={p.id} value={p.id}>
                {p.sku} — {p.name} (PKR {Math.round(p.unitCostPkr).toLocaleString("en-US")})
              </option>
            ))}
          </select>
        </label>

        <label style={{ display: "grid", gap: "4px", fontSize: "12.5px" }}>
          Quantity
          <input
            className="input"
            type="number"
            min={1}
            max={10000}
            value={quantity}
            onChange={(e) => setQuantity(Math.max(1, Number(e.target.value) || 1))}
          />
        </label>

        <label style={{ display: "grid", gap: "4px", fontSize: "12.5px" }}>
          Notes (optional)
          <input
            className="input"
            type="text"
            placeholder="Delivery instructions..."
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
          />
        </label>

        <button
          className="btn primary"
          type="button"
          disabled={submitting || !activeProductId}
          onClick={submitDraft}
        >
          {submitting ? "Adding..." : "Add to PO Draft"}
        </button>
      </div>
    </div>
  );
}

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(<ReorderFormWidget />);
}
