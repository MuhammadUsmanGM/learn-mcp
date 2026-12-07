import type { Client } from "pg";
import { z } from "zod";

export const ORDER_STATUSES = [
  "pending",
  "confirmed",
  "shipped",
  "delivered",
  "cancelled",
] as const;

export const OrderStatusSchema = z.enum(ORDER_STATUSES);

const isoDateRegex = /^\d{4}-\d{2}-\d{2}$/;

export const ListOrdersInputSchema = z.object({
  dateFrom: z
    .string()
    .regex(isoDateRegex, "Use YYYY-MM-DD format.")
    .optional()
    .describe("Optional start date filter (inclusive), YYYY-MM-DD."),
  dateTo: z
    .string()
    .regex(isoDateRegex, "Use YYYY-MM-DD format.")
    .optional()
    .describe("Optional end date filter (inclusive), YYYY-MM-DD."),
  customerId: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .optional()
    .describe("Optional customer ID filter, e.g. 'CUST-01'."),
  productId: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .optional()
    .describe("Optional product ID/SKU filter, e.g. 'SKU-RICE-25'."),
  status: OrderStatusSchema.optional().describe("Optional order status filter."),
  limit: z
    .number()
    .int()
    .min(1)
    .max(50)
    .default(10)
    .describe("Page size (1 to 50, default 10)."),
  cursor: z
    .string()
    .min(1)
    .optional()
    .describe("Opaque pagination cursor returned as nextCursor by a previous list_orders call."),
});

export const GetSalesSummaryInputSchema = z.object({
  groupBy: z
    .enum(["month", "product", "customer"])
    .describe("How to group totals: 'month', 'product', or 'customer'."),
  dateFrom: z
    .string()
    .regex(isoDateRegex, "Use YYYY-MM-DD format.")
    .optional()
    .describe("Optional start date filter (inclusive), YYYY-MM-DD."),
  dateTo: z
    .string()
    .regex(isoDateRegex, "Use YYYY-MM-DD format.")
    .optional()
    .describe("Optional end date filter (inclusive), YYYY-MM-DD."),
});

export const CreateOrderInputSchema = z.object({
  customerId: z
    .string()
    .trim()
    .min(1, "customerId is required.")
    .max(64)
    .describe("Existing customer ID in your company, e.g. 'CUST-01'."),
  orderDate: z
    .string()
    .regex(isoDateRegex, "Use YYYY-MM-DD format.")
    .optional()
    .describe("Optional order date in YYYY-MM-DD (defaults to today UTC)."),
  notes: z
    .string()
    .trim()
    .max(500)
    .optional()
    .describe("Optional short order note (max 500 characters)."),
  items: z
    .array(
      z.object({
        productId: z
          .string()
          .trim()
          .min(1, "productId is required.")
          .max(64)
          .describe("Existing product ID/SKU in your company, e.g. 'SKU-RICE-25'."),
        quantity: z
          .number()
          .int()
          .min(1, "Quantity must be at least 1.")
          .max(10000, "Quantity must be 10,000 or fewer.")
          .describe("Whole number of units to order."),
      })
    )
    .min(1, "At least one order item is required.")
    .max(50, "Maximum 50 line items per order."),
});

interface OrderCursor {
  d: string;
  id: string;
}

function encodeCursor(cursor: OrderCursor): string {
  return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url");
}

function decodeCursor(raw: string): OrderCursor | null {
  try {
    const parsed = JSON.parse(
      Buffer.from(raw, "base64url").toString("utf8")
    ) as Partial<OrderCursor>;
    if (
      typeof parsed.d === "string" &&
      isoDateRegex.test(parsed.d) &&
      typeof parsed.id === "string" &&
      parsed.id.length > 0
    ) {
      return { d: parsed.d, id: parsed.id };
    }
    return null;
  } catch {
    return null;
  }
}

export interface OrderSummaryRow {
  orderId: string;
  orderDate: string;
  status: string;
  customerId: string;
  customerName: string;
  lineCount: number;
  totalPkr: number;
}

export async function listOrders(
  client: Client,
  orgId: string,
  input: z.infer<typeof ListOrdersInputSchema>
): Promise<
  | { ok: true; orders: OrderSummaryRow[]; count: number; nextCursor: string | null }
  | { ok: false; error: string }
> {
  const params: unknown[] = [orgId];
  const conditions: string[] = ["o.org_id = $1"];

  if (input.dateFrom) {
    params.push(input.dateFrom);
    conditions.push(`o.order_date >= $${params.length}::date`);
  }
  if (input.dateTo) {
    params.push(input.dateTo);
    conditions.push(`o.order_date <= $${params.length}::date`);
  }
  if (input.customerId) {
    params.push(input.customerId);
    conditions.push(`o.customer_id = $${params.length}`);
  }
  if (input.status) {
    params.push(input.status);
    conditions.push(`o.status = $${params.length}`);
  }
  if (input.productId) {
    params.push(input.productId);
    conditions.push(
      `EXISTS (SELECT 1 FROM public.order_items f WHERE f.org_id = o.org_id AND f.order_id = o.id AND f.product_id = $${params.length})`
    );
  }
  if (input.cursor) {
    const decoded = decodeCursor(input.cursor);
    if (!decoded) {
      return {
        ok: false,
        error: "Invalid pagination cursor. Call list_orders without a cursor to start from page 1.",
      };
    }
    params.push(decoded.d, decoded.id);
    const dIdx = params.length - 1;
    const idIdx = params.length;
    conditions.push(`(o.order_date, o.id) < ($${dIdx}::date, $${idIdx})`);
  }

  params.push(input.limit + 1);
  const limitIdx = params.length;

  const sql = `
    SELECT
      o.id AS order_id,
      o.order_date::text AS order_date,
      o.status,
      c.id AS customer_id,
      c.name AS customer_name,
      COUNT(oi.line_number)::int AS line_count,
      ROUND(COALESCE(SUM(oi.quantity * oi.unit_price_pkr), 0), 2)::float8 AS total_pkr
    FROM public.orders o
    JOIN public.customers c
      ON c.org_id = o.org_id AND c.id = o.customer_id
    LEFT JOIN public.order_items oi
      ON oi.org_id = o.org_id AND oi.order_id = o.id
    WHERE ${conditions.join(" AND ")}
    GROUP BY o.id, o.order_date, o.status, c.id, c.name
    ORDER BY o.order_date DESC, o.id DESC
    LIMIT $${limitIdx}
  `;

  const res = await client.query<{
    order_id: string;
    order_date: string;
    status: string;
    customer_id: string;
    customer_name: string;
    line_count: number;
    total_pkr: number;
  }>(sql, params);

  const hasMore = res.rows.length > input.limit;
  const pageRows = hasMore ? res.rows.slice(0, input.limit) : res.rows;
  const last = pageRows[pageRows.length - 1];
  const nextCursor =
    hasMore && last
      ? encodeCursor({ d: last.order_date, id: last.order_id })
      : null;

  return {
    ok: true,
    orders: pageRows.map((r) => ({
      orderId: r.order_id,
      orderDate: r.order_date,
      status: r.status,
      customerId: r.customer_id,
      customerName: r.customer_name,
      lineCount: r.line_count,
      totalPkr: r.total_pkr,
    })),
    count: pageRows.length,
    nextCursor,
  };
}

export async function getSalesSummary(
  client: Client,
  orgId: string,
  input: z.infer<typeof GetSalesSummaryInputSchema>
): Promise<{
  groupBy: "month" | "product" | "customer";
  rowCount: number;
  rows: Array<Record<string, unknown>>;
}> {
  const params: unknown[] = [orgId];
  const dateFilters: string[] = ["o.org_id = $1", "o.status <> 'cancelled'"];

  if (input.dateFrom) {
    params.push(input.dateFrom);
    dateFilters.push(`o.order_date >= $${params.length}::date`);
  }
  if (input.dateTo) {
    params.push(input.dateTo);
    dateFilters.push(`o.order_date <= $${params.length}::date`);
  }

  const whereClause = dateFilters.join(" AND ");
  let sql: string;

  if (input.groupBy === "month") {
    sql = `
      SELECT
        TO_CHAR(DATE_TRUNC('month', o.order_date), 'YYYY-MM') AS month,
        COUNT(DISTINCT o.id)::int AS order_count,
        ROUND(SUM(oi.quantity * oi.unit_price_pkr), 2)::float8 AS revenue_pkr
      FROM public.orders o
      JOIN public.order_items oi
        ON oi.org_id = o.org_id AND oi.order_id = o.id
      WHERE ${whereClause}
      GROUP BY 1
      ORDER BY 1 ASC
    `;
  } else if (input.groupBy === "product") {
    sql = `
      SELECT
        p.sku,
        p.name AS product_name,
        SUM(oi.quantity)::int AS units_sold,
        ROUND(SUM(oi.quantity * oi.unit_price_pkr), 2)::float8 AS revenue_pkr
      FROM public.orders o
      JOIN public.order_items oi
        ON oi.org_id = o.org_id AND oi.order_id = o.id
      JOIN public.products p
        ON p.org_id = oi.org_id AND p.id = oi.product_id
      WHERE ${whereClause}
      GROUP BY p.sku, p.name
      ORDER BY revenue_pkr DESC
    `;
  } else {
    sql = `
      SELECT
        c.id AS customer_id,
        c.name AS customer_name,
        c.city,
        COUNT(DISTINCT o.id)::int AS order_count,
        ROUND(SUM(oi.quantity * oi.unit_price_pkr), 2)::float8 AS revenue_pkr
      FROM public.orders o
      JOIN public.customers c
        ON c.org_id = o.org_id AND c.id = o.customer_id
      JOIN public.order_items oi
        ON oi.org_id = o.org_id AND oi.order_id = o.id
      WHERE ${whereClause}
      GROUP BY c.id, c.name, c.city
      ORDER BY revenue_pkr DESC
    `;
  }

  const res = await client.query<Record<string, unknown>>(sql, params);
  return {
    groupBy: input.groupBy,
    rowCount: res.rows.length,
    rows: res.rows,
  };
}

export async function createOrder(
  client: Client,
  orgId: string,
  input: z.infer<typeof CreateOrderInputSchema>,
  options: { orderId?: string } = {}
): Promise<
  | {
      ok: true;
      order: {
        orderId: string;
        customerId: string;
        customerName: string;
        orderDate: string;
        status: string;
        totalPkr: number;
        items: Array<{
          lineNumber: number;
          productId: string;
          productName: string;
          quantity: number;
          unitPricePkr: number;
          lineTotalPkr: number;
        }>;
      };
    }
  | { ok: false; error: string }
> {
  // Identical "not found" error whether missing or belonging to another company (lesson 19.10)
  const customerRes = await client.query<{ id: string; name: string }>(
    `SELECT id, name FROM public.customers WHERE org_id = $1 AND id = $2 LIMIT 1`,
    [orgId, input.customerId]
  );
  const customer = customerRes.rows[0];
  if (!customer) {
    return {
      ok: false,
      error: `Customer "${input.customerId}" was not found. Use get_sales_summary with groupBy="customer" to see available customer IDs.`,
    };
  }

  const uniqueProductIds = [...new Set(input.items.map((i) => i.productId))];
  const productsRes = await client.query<{
    id: string;
    name: string;
    catalog_price_pkr: string;
  }>(
    `SELECT id, name, catalog_price_pkr::text AS catalog_price_pkr
     FROM public.products
     WHERE org_id = $1 AND id = ANY($2::text[]) AND active = TRUE`,
    [orgId, uniqueProductIds]
  );

  const productById = new Map(
    productsRes.rows.map((p) => [
      p.id,
      { name: p.name, price: Number(p.catalog_price_pkr) },
    ])
  );

  for (const item of input.items) {
    if (!productById.has(item.productId)) {
      return {
        ok: false,
        error: `Product "${item.productId}" was not found. Use get_sales_summary with groupBy="product" to see available product IDs.`,
      };
    }
  }

  const orderDate = input.orderDate ?? new Date().toISOString().slice(0, 10);
  const orderId =
    options.orderId ??
    `ORD-${orderDate.slice(0, 4)}-${crypto.randomUUID().slice(0, 6).toUpperCase()}`;

  await client.query(
    `INSERT INTO public.orders (org_id, id, customer_id, order_date, status, notes)
     VALUES ($1, $2, $3, $4::date, 'confirmed', $5)`,
    [orgId, orderId, customer.id, orderDate, input.notes ?? null]
  );

  const createdItems: Array<{
    lineNumber: number;
    productId: string;
    productName: string;
    quantity: number;
    unitPricePkr: number;
    lineTotalPkr: number;
  }> = [];
  let totalPkr = 0;

  for (let i = 0; i < input.items.length; i++) {
    const item = input.items[i];
    const product = productById.get(item.productId)!;
    const lineNumber = i + 1;
    const lineTotalPkr = Math.round(item.quantity * product.price * 100) / 100;
    totalPkr = Math.round((totalPkr + lineTotalPkr) * 100) / 100;

    // Deliberate copy on purpose: snapshot catalog_price_pkr into unit_price_pkr
    await client.query(
      `INSERT INTO public.order_items (org_id, order_id, line_number, product_id, quantity, unit_price_pkr)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [orgId, orderId, lineNumber, item.productId, item.quantity, product.price]
    );

    createdItems.push({
      lineNumber,
      productId: item.productId,
      productName: product.name,
      quantity: item.quantity,
      unitPricePkr: product.price,
      lineTotalPkr,
    });
  }

  return {
    ok: true,
    order: {
      orderId,
      customerId: customer.id,
      customerName: customer.name,
      orderDate,
      status: "confirmed",
      totalPkr,
      items: createdItems,
    },
  };
}

export interface OrderFormCatalog {
  customers: Array<{ id: string; name: string; city: string }>;
  products: Array<{
    id: string;
    sku: string;
    name: string;
    catalogPricePkr: number;
  }>;
}

/**
 * Loads the signed-in company's customers and active products for the OrderForm widget.
 * Must run inside forTenant(env, ctx, ...) with forced RLS active.
 */
export async function getOrderFormCatalog(
  client: Client,
  orgId: string
): Promise<OrderFormCatalog> {
  const customersRes = await client.query<{
    id: string;
    name: string;
    city: string;
  }>(
    `SELECT id, name, city
     FROM public.customers
     WHERE org_id = $1
     ORDER BY name ASC
     LIMIT 100`,
    [orgId]
  );

  const productsRes = await client.query<{
    id: string;
    sku: string;
    name: string;
    catalog_price_pkr: string;
  }>(
    `SELECT id, sku, name, catalog_price_pkr
     FROM public.products
     WHERE org_id = $1 AND active = TRUE
     ORDER BY name ASC
     LIMIT 100`,
    [orgId]
  );

  return {
    customers: customersRes.rows,
    products: productsRes.rows.map((p) => ({
      id: p.id,
      sku: p.sku,
      name: p.name,
      catalogPricePkr: Number(p.catalog_price_pkr),
    })),
  };
}
