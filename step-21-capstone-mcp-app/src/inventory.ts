import { z } from "zod";

export const ListInventoryInputSchema = z.object({
  lowStockOnly: z
    .boolean()
    .optional()
    .default(false)
    .describe("When true, return only SKUs where qtyOnHand <= reorderPoint."),
  search: z
    .string()
    .max(80)
    .optional()
    .describe("Optional substring filter on SKU, product name, or category."),
});

export const AdjustStockInputSchema = z.object({
  productId: z.string().min(1).max(64).describe("Product ID in the caller's company."),
  delta: z
    .number()
    .int()
    .min(-10000)
    .max(10000)
    .refine((n) => n !== 0, "delta must be non-zero")
    .describe("Positive for stock received, negative for stock issued/damaged."),
  reason: z.string().min(2).max(160).describe("Reason for the stock adjustment."),
  confirmToken: z
    .string()
    .optional()
    .describe("Sealed confirmation token required for negative stock adjustments."),
});

export const AddToPoDraftInputSchema = z.object({
  supplierId: z.string().min(1).max(64).describe("Supplier ID in the caller's company."),
  productId: z.string().min(1).max(64).describe("Product ID to reorder."),
  quantity: z.number().int().min(1).max(10000).describe("Order quantity."),
  notes: z.string().max(300).optional().describe("Optional delivery or PO notes."),
});

export const CreatePurchaseOrderInputSchema = z.object({
  supplierId: z.string().min(1).max(64).describe("Supplier ID in the caller's company."),
  productId: z.string().min(1).max(64).describe("Product ID to order."),
  quantity: z.number().int().min(1).max(10000).describe("Quantity to order."),
  notes: z.string().max(300).optional().describe("Optional PO notes."),
  confirmToken: z
    .string()
    .optional()
    .describe("Sealed confirmation token required to submit a purchase order."),
});

export const ReceivePoInputSchema = z.object({
  poId: z.string().min(1).max(64).describe("Purchase order ID to mark received."),
});

export interface InventorySupplier {
  id: string;
  orgId: string;
  name: string;
  leadTimeDays: number;
  paymentTerms: string;
}

export interface InventoryProduct {
  id: string;
  orgId: string;
  sku: string;
  name: string;
  category: string;
  unitCostPkr: number;
  qtyOnHand: number;
  reorderPoint: number;
  preferredSupplierId: string;
}

export interface InventoryPurchaseOrder {
  id: string;
  orgId: string;
  supplierId: string;
  supplierName: string;
  status: "open" | "received";
  itemCount: number;
  totalCostPkr: number;
  createdAt: string;
  notes: string | null;
}

/**
 * Ensures the D1 inventory demo tables exist and seeds two isolated sample
 * companies (`org_apex_pharma` and `org_karachi_fresh`) plus starter rows for
 * any newly authenticated company so every tenant works out of the box.
 */
export async function ensureInventorySchema(db: D1Database): Promise<void> {
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS inv_suppliers (
      org_id TEXT NOT NULL,
      id TEXT NOT NULL,
      name TEXT NOT NULL,
      lead_time_days INTEGER NOT NULL,
      payment_terms TEXT NOT NULL,
      PRIMARY KEY (org_id, id)
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS inv_products (
      org_id TEXT NOT NULL,
      id TEXT NOT NULL,
      sku TEXT NOT NULL,
      name TEXT NOT NULL,
      category TEXT NOT NULL,
      unit_cost_pkr REAL NOT NULL,
      qty_on_hand INTEGER NOT NULL,
      reorder_point INTEGER NOT NULL,
      preferred_supplier_id TEXT NOT NULL,
      PRIMARY KEY (org_id, id)
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS inv_purchase_orders (
      org_id TEXT NOT NULL,
      id TEXT NOT NULL,
      supplier_id TEXT NOT NULL,
      status TEXT NOT NULL,
      total_cost_pkr REAL NOT NULL,
      item_count INTEGER NOT NULL,
      notes TEXT,
      created_at TEXT NOT NULL,
      PRIMARY KEY (org_id, id)
    )`),
  ]);
}

export async function seedCompanyInventoryIfEmpty(
  db: D1Database,
  orgId: string
): Promise<void> {
  await ensureInventorySchema(db);
  const existing = await db
    .prepare("SELECT COUNT(*) AS cnt FROM inv_products WHERE org_id = ?")
    .bind(orgId)
    .first<{ cnt: number }>();
  if ((existing?.cnt ?? 0) > 0) return;

  const isKarachi = orgId === "org_karachi_fresh";
  const sup1 = isKarachi ? "SUP-KF-1" : "SUP-AP-1";
  const sup2 = isKarachi ? "SUP-KF-2" : "SUP-AP-2";

  await db.batch([
    db
      .prepare(
        `INSERT OR IGNORE INTO inv_suppliers (org_id, id, name, lead_time_days, payment_terms)
         VALUES (?, ?, ?, ?, ?)`
      )
      .bind(
        orgId,
        sup1,
        isKarachi ? "Sindh Cold-Chain Supply" : "Lahore Cryo Packaging",
        3,
        "Net 15"
      ),
    db
      .prepare(
        `INSERT OR IGNORE INTO inv_suppliers (org_id, id, name, lead_time_days, payment_terms)
         VALUES (?, ?, ?, ?, ?)`
      )
      .bind(
        orgId,
        sup2,
        isKarachi ? "Port Qasim Dry Goods" : "Punjab Medical Plastics",
        5,
        "Net 30"
      ),
    db
      .prepare(
        `INSERT OR IGNORE INTO inv_products (org_id, id, sku, name, category, unit_cost_pkr, qty_on_hand, reorder_point, preferred_supplier_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        orgId,
        "PROD-1",
        isKarachi ? "KF-BOX-40" : "SKU-COLD-50",
        isKarachi ? "Insulated Seafood Crate 40L" : "Vaccine Cold-Chain Box 50L",
        "Cold-Chain",
        4500,
        6,
        15,
        sup1
      ),
    db
      .prepare(
        `INSERT OR IGNORE INTO inv_products (org_id, id, sku, name, category, unit_cost_pkr, qty_on_hand, reorder_point, preferred_supplier_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        orgId,
        "PROD-2",
        isKarachi ? "KF-GEL-10" : "SKU-GEL-20",
        isKarachi ? "Phase-Change Ice Pack 10pk" : "Medical Gel Pack 20pk",
        "Cold-Chain",
        1200,
        42,
        20,
        sup1
      ),
    db
      .prepare(
        `INSERT OR IGNORE INTO inv_products (org_id, id, sku, name, category, unit_cost_pkr, qty_on_hand, reorder_point, preferred_supplier_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        orgId,
        "PROD-3",
        isKarachi ? "KF-LOGGER-1" : "SKU-TEMP-01",
        isKarachi ? "USB Temp Logger" : "WHO Vaccine Temp Logger",
        "Sensors",
        3200,
        4,
        10,
        sup2
      ),
    db
      .prepare(
        `INSERT OR IGNORE INTO inv_purchase_orders (org_id, id, supplier_id, status, total_cost_pkr, item_count, notes, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .bind(
        orgId,
        isKarachi ? "PO-KF-101" : "PO-AP-101",
        sup1,
        "open",
        90000,
        1,
        "Weekly cold-chain replenishment",
        new Date().toISOString()
      ),
  ]);
}

export async function listInventoryProducts(
  db: D1Database,
  orgId: string,
  input: z.infer<typeof ListInventoryInputSchema>
) {
  await seedCompanyInventoryIfEmpty(db, orgId);
  const rows = await db
    .prepare(
      `SELECT p.id, p.org_id, p.sku, p.name, p.category, p.unit_cost_pkr,
              p.qty_on_hand, p.reorder_point, p.preferred_supplier_id,
              s.name AS supplier_name
       FROM inv_products p
       JOIN inv_suppliers s ON s.org_id = p.org_id AND s.id = p.preferred_supplier_id
       WHERE p.org_id = ?
       ORDER BY (p.qty_on_hand <= p.reorder_point) DESC, p.sku ASC`
    )
    .bind(orgId)
    .all<{
      id: string;
      org_id: string;
      sku: string;
      name: string;
      category: string;
      unit_cost_pkr: number;
      qty_on_hand: number;
      reorder_point: number;
      preferred_supplier_id: string;
      supplier_name: string;
    }>();

  const q = (input.search ?? "").trim().toLowerCase();
  const products = (rows.results ?? [])
    .map((r) => ({
      id: r.id,
      sku: r.sku,
      name: r.name,
      category: r.category,
      unitCostPkr: Number(r.unit_cost_pkr),
      qtyOnHand: Number(r.qty_on_hand),
      reorderPoint: Number(r.reorder_point),
      preferredSupplierId: r.preferred_supplier_id,
      supplierName: r.supplier_name,
      lowStock: Number(r.qty_on_hand) <= Number(r.reorder_point),
    }))
    .filter((p) => {
      if (input.lowStockOnly && !p.lowStock) return false;
      if (!q) return true;
      return (
        p.sku.toLowerCase().includes(q) ||
        p.name.toLowerCase().includes(q) ||
        p.category.toLowerCase().includes(q)
      );
    });

  return { count: products.length, products };
}

export async function listSuppliers(db: D1Database, orgId: string) {
  await seedCompanyInventoryIfEmpty(db, orgId);
  const rows = await db
    .prepare(
      `SELECT id, name, lead_time_days, payment_terms
       FROM inv_suppliers
       WHERE org_id = ?
       ORDER BY name ASC`
    )
    .bind(orgId)
    .all<{
      id: string;
      name: string;
      lead_time_days: number;
      payment_terms: string;
    }>();

  return (rows.results ?? []).map((s) => ({
    id: s.id,
    name: s.name,
    leadTimeDays: Number(s.lead_time_days),
    paymentTerms: s.payment_terms,
  }));
}

export async function listPurchaseOrders(db: D1Database, orgId: string) {
  await seedCompanyInventoryIfEmpty(db, orgId);
  const rows = await db
    .prepare(
      `SELECT po.id, po.supplier_id, s.name AS supplier_name, po.status,
              po.total_cost_pkr, po.item_count, po.notes, po.created_at
       FROM inv_purchase_orders po
       JOIN inv_suppliers s ON s.org_id = po.org_id AND s.id = po.supplier_id
       WHERE po.org_id = ?
       ORDER BY po.created_at DESC`
    )
    .bind(orgId)
    .all<{
      id: string;
      supplier_id: string;
      supplier_name: string;
      status: "open" | "received";
      total_cost_pkr: number;
      item_count: number;
      notes: string | null;
      created_at: string;
    }>();

  return (rows.results ?? []).map((r) => ({
    id: r.id,
    supplierId: r.supplier_id,
    supplierName: r.supplier_name,
    status: r.status,
    totalCostPkr: Number(r.total_cost_pkr),
    itemCount: Number(r.item_count),
    notes: r.notes,
    createdAt: r.created_at,
  }));
}

export async function adjustProductStock(
  db: D1Database,
  orgId: string,
  productId: string,
  delta: number
): Promise<{ ok: true; sku: string; newQty: number } | { ok: false; error: string }> {
  await seedCompanyInventoryIfEmpty(db, orgId);
  const prod = await db
    .prepare("SELECT sku, qty_on_hand FROM inv_products WHERE org_id = ? AND id = ?")
    .bind(orgId, productId)
    .first<{ sku: string; qty_on_hand: number }>();

  if (!prod) {
    return { ok: false, error: `Product '${productId}' not found in your company.` };
  }
  const nextQty = Number(prod.qty_on_hand) + delta;
  if (nextQty < 0) {
    return {
      ok: false,
      error: `Cannot reduce ${prod.sku} below 0 (current: ${prod.qty_on_hand}, delta: ${delta}).`,
    };
  }
  await db
    .prepare("UPDATE inv_products SET qty_on_hand = ? WHERE org_id = ? AND id = ?")
    .bind(nextQty, orgId, productId)
    .run();

  return { ok: true, sku: prod.sku, newQty: nextQty };
}

export async function createPurchaseOrderRecord(
  db: D1Database,
  orgId: string,
  input: { supplierId: string; productId: string; quantity: number; notes?: string }
): Promise<
  | { ok: true; poId: string; totalCostPkr: number; supplierName: string }
  | { ok: false; error: string }
> {
  await seedCompanyInventoryIfEmpty(db, orgId);
  const sup = await db
    .prepare("SELECT name FROM inv_suppliers WHERE org_id = ? AND id = ?")
    .bind(orgId, input.supplierId)
    .first<{ name: string }>();
  if (!sup) {
    return { ok: false, error: `Supplier '${input.supplierId}' not found in your company.` };
  }

  const prod = await db
    .prepare("SELECT unit_cost_pkr FROM inv_products WHERE org_id = ? AND id = ?")
    .bind(orgId, input.productId)
    .first<{ unit_cost_pkr: number }>();
  if (!prod) {
    return { ok: false, error: `Product '${input.productId}' not found in your company.` };
  }

  const poId = `PO-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  const totalCostPkr = Number(prod.unit_cost_pkr) * input.quantity;
  await db
    .prepare(
      `INSERT INTO inv_purchase_orders (org_id, id, supplier_id, status, total_cost_pkr, item_count, notes, created_at)
       VALUES (?, ?, ?, 'open', ?, 1, ?, ?)`
    )
    .bind(
      orgId,
      poId,
      input.supplierId,
      totalCostPkr,
      input.notes ?? null,
      new Date().toISOString()
    )
    .run();

  return { ok: true, poId, totalCostPkr, supplierName: sup.name };
}

export async function getInventoryKpis(
  db: D1Database,
  orgId: string,
  draftItemCount: number
) {
  await seedCompanyInventoryIfEmpty(db, orgId);
  const { products } = await listInventoryProducts(db, orgId, { lowStockOnly: false });
  const pos = await listPurchaseOrders(db, orgId);

  const totalSkus = products.length;
  const totalUnitsOnHand = products.reduce((s, p) => s + p.qtyOnHand, 0);
  const stockValuationPkr = products.reduce(
    (s, p) => s + p.qtyOnHand * p.unitCostPkr,
    0
  );
  const lowStockCount = products.filter((p) => p.lowStock).length;
  const openPos = pos.filter((po) => po.status === "open");
  const openPoSpendPkr = openPos.reduce((s, po) => s + po.totalCostPkr, 0);

  return {
    totalSkus,
    totalUnitsOnHand,
    stockValuationPkr,
    lowStockCount,
    openPoCount: openPos.length,
    openPoSpendPkr,
    draftItemCount,
  };
}
