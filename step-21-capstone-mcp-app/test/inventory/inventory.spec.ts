import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import capstonePrompts from "../../evals/capstone-prompts.json";
import {
  adjustProductStock,
  createPurchaseOrderRecord,
  getInventoryKpis,
  listInventoryProducts,
  listPurchaseOrders,
  listSuppliers,
} from "../../src/inventory";
import {
  INV_KPI_CARD_HTML,
  PLAN_CARD_HTML,
  PO_CARD_HTML,
  REORDER_FORM_HTML,
  STOCK_TABLE_HTML,
  WEEKLY_REORDER_REVIEW_SKILL_MD,
  WIDGET_URIS,
} from "../../src/widgets/generated";

describe("Step 21 — Stockroom Inventory Capstone: Isolation, Widgets & Evals", () => {
  it("isolates inventory products, suppliers, and purchase orders across two sample companies", async () => {
    const apex = await listInventoryProducts(env.AUTH_DB, "org_apex_pharma", {
      lowStockOnly: false,
    });
    const karachi = await listInventoryProducts(env.AUTH_DB, "org_karachi_fresh", {
      lowStockOnly: false,
    });

    expect(apex.count).toBe(3);
    expect(karachi.count).toBe(3);
    expect(apex.products.map((p) => p.sku)).toContain("SKU-COLD-50");
    expect(apex.products.map((p) => p.sku)).not.toContain("KF-BOX-40");
    expect(karachi.products.map((p) => p.sku)).toContain("KF-BOX-40");
    expect(karachi.products.map((p) => p.sku)).not.toContain("SKU-COLD-50");

    // Cross-tenant PO creation using Company A's supplier from Company B is refused.
    const crossPo = await createPurchaseOrderRecord(env.AUTH_DB, "org_karachi_fresh", {
      supplierId: "SUP-AP-1",
      productId: "PROD-1",
      quantity: 5,
    });
    expect(crossPo.ok).toBe(false);

    // Valid adjustment & KPIs stay scoped to Apex Pharma only.
    const adj = await adjustProductStock(env.AUTH_DB, "org_apex_pharma", "PROD-1", 10);
    expect(adj.ok).toBe(true);
    const kpis = await getInventoryKpis(env.AUTH_DB, "org_apex_pharma", 1);
    expect(kpis.totalSkus).toBe(3);
    expect(kpis.draftItemCount).toBe(1);

    const supApex = await listSuppliers(env.AUTH_DB, "org_apex_pharma");
    const poKarachi = await listPurchaseOrders(env.AUTH_DB, "org_karachi_fresh");
    expect(supApex.every((s) => s.id.startsWith("SUP-AP"))).toBe(true);
    expect(poKarachi.every((po) => po.supplierId.startsWith("SUP-KF"))).toBe(true);
  });

  it("bundles all 5 Stockroom Inventory MCP Apps widgets and the weekly-reorder-review skill", () => {
    expect(WIDGET_URIS.STOCK_TABLE).toBe("ui://stockroom-inv/stock-table.html");
    expect(WIDGET_URIS.REORDER_FORM).toBe("ui://stockroom-inv/reorder-form.html");
    expect(WIDGET_URIS.PO_CARD).toBe("ui://stockroom-inv/po-card.html");
    expect(WIDGET_URIS.INV_KPI_CARD).toBe("ui://stockroom-inv/inv-kpi-card.html");
    expect(WIDGET_URIS.PLAN_CARD).toBe("ui://stockroom/plan-card.html");

    expect(STOCK_TABLE_HTML).toContain("Stockroom Inventory Table");
    expect(REORDER_FORM_HTML).toContain("Stockroom Reorder Form");
    expect(PO_CARD_HTML).toContain("Stockroom Purchase Orders");
    expect(INV_KPI_CARD_HTML).toContain("Stockroom Inventory KPIs");
    expect(PLAN_CARD_HTML).toContain("Stockroom Plan & Usage");
    expect(WEEKLY_REORDER_REVIEW_SKILL_MD).toContain("weekly-reorder-review");
  });

  it("contains 25 capstone eval prompts covering worker and manager intents", () => {
    expect(capstonePrompts).toHaveLength(25);
    const widgets = new Set(capstonePrompts.map((p) => p.expectedWidget).filter(Boolean));
    expect(widgets.size).toBe(5);
  });
});
