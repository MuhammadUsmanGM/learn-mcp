import type { Client } from "pg";
import { z } from "zod";

export const BUSINESS_QUESTIONS = [
  "monthly_revenue",
  "top_products",
  "best_customers",
  "revenue_by_category",
  "revenue_by_city",
  "average_order_value",
  "order_status_breakdown",
  "repeat_customers",
  "price_variance_vs_catalog",
  "quarterly_summary",
] as const;

export const BusinessQuestionSchema = z
  .enum(BUSINESS_QUESTIONS)
  .describe(
    "One of ten pre-reviewed business questions: monthly_revenue, top_products, best_customers, revenue_by_category, revenue_by_city, average_order_value, order_status_breakdown, repeat_customers, price_variance_vs_catalog, or quarterly_summary."
  );

export type BusinessQuestion = z.infer<typeof BusinessQuestionSchema>;

export const DESIGN_COMPARISONS = [
  "customer_cities",
  "product_prices",
  "order_totals",
  "multi_item_lines",
] as const;

export const DesignComparisonSchema = z
  .enum(DESIGN_COMPARISONS)
  .describe(
    "Which flat-vs-3NF anomaly comparison to run: customer_cities, product_prices, order_totals, or multi_item_lines."
  );

export type DesignComparison = z.infer<typeof DesignComparisonSchema>;

const FIXED_BUSINESS_QUERIES: Record<
  BusinessQuestion,
  { title: string; description: string; sql: string }
> = {
  monthly_revenue: {
    title: "Monthly Revenue (excluding cancelled orders)",
    description: "Total non-cancelled revenue and order count grouped by calendar month.",
    sql: `
      SELECT
        TO_CHAR(DATE_TRUNC('month', o.order_date), 'YYYY-MM') AS month,
        COUNT(DISTINCT o.id)::int AS order_count,
        ROUND(SUM(oi.quantity * oi.unit_price_pkr), 2)::float8 AS revenue_pkr
      FROM public.orders o
      JOIN public.order_items oi
        ON oi.org_id = o.org_id AND oi.order_id = o.id
      WHERE o.org_id = $1 AND o.status <> 'cancelled'
      GROUP BY 1
      ORDER BY 1 ASC
    `,
  },
  top_products: {
    title: "Top Products by Revenue",
    description: "Products ranked by total non-cancelled revenue and units sold.",
    sql: `
      SELECT
        p.sku,
        p.name AS product_name,
        c.name AS category_name,
        SUM(oi.quantity)::int AS units_sold,
        ROUND(SUM(oi.quantity * oi.unit_price_pkr), 2)::float8 AS revenue_pkr
      FROM public.order_items oi
      JOIN public.orders o
        ON o.org_id = oi.org_id AND o.id = oi.order_id
      JOIN public.products p
        ON p.org_id = oi.org_id AND p.id = oi.product_id
      JOIN public.categories c
        ON c.org_id = p.org_id AND c.id = p.category_id
      WHERE o.org_id = $1 AND o.status <> 'cancelled'
      GROUP BY p.sku, p.name, c.name
      ORDER BY revenue_pkr DESC
    `,
  },
  best_customers: {
    title: "Best Customers by Total Spend",
    description: "Customers ranked by non-cancelled order spend and order count.",
    sql: `
      SELECT
        cu.id AS customer_id,
        cu.name AS customer_name,
        cu.city,
        COUNT(DISTINCT o.id)::int AS order_count,
        ROUND(SUM(oi.quantity * oi.unit_price_pkr), 2)::float8 AS total_spend_pkr
      FROM public.customers cu
      JOIN public.orders o
        ON o.org_id = cu.org_id AND o.customer_id = cu.id
      JOIN public.order_items oi
        ON oi.org_id = o.org_id AND oi.order_id = o.id
      WHERE cu.org_id = $1 AND o.status <> 'cancelled'
      GROUP BY cu.id, cu.name, cu.city
      ORDER BY total_spend_pkr DESC
    `,
  },
  revenue_by_category: {
    title: "Revenue by Product Category",
    description: "Non-cancelled sales and estimated tax grouped by product category.",
    sql: `
      SELECT
        c.name AS category_name,
        c.tax_rate_pct::float8 AS tax_rate_pct,
        SUM(oi.quantity)::int AS units_sold,
        ROUND(SUM(oi.quantity * oi.unit_price_pkr), 2)::float8 AS revenue_pkr
      FROM public.categories c
      JOIN public.products p
        ON p.org_id = c.org_id AND p.category_id = c.id
      JOIN public.order_items oi
        ON oi.org_id = p.org_id AND oi.product_id = p.id
      JOIN public.orders o
        ON o.org_id = oi.org_id AND o.id = oi.order_id
      WHERE c.org_id = $1 AND o.status <> 'cancelled'
      GROUP BY c.name, c.tax_rate_pct
      ORDER BY revenue_pkr DESC
    `,
  },
  revenue_by_city: {
    title: "Revenue by Customer City",
    description: "Non-cancelled revenue grouped by each customer's single canonical city in 3NF.",
    sql: `
      SELECT
        cu.city,
        COUNT(DISTINCT cu.id)::int AS customer_count,
        COUNT(DISTINCT o.id)::int AS order_count,
        ROUND(SUM(oi.quantity * oi.unit_price_pkr), 2)::float8 AS revenue_pkr
      FROM public.customers cu
      JOIN public.orders o
        ON o.org_id = cu.org_id AND o.customer_id = cu.id
      JOIN public.order_items oi
        ON oi.org_id = o.org_id AND oi.order_id = o.id
      WHERE cu.org_id = $1 AND o.status <> 'cancelled'
      GROUP BY cu.city
      ORDER BY revenue_pkr DESC
    `,
  },
  average_order_value: {
    title: "Average Order Value (AOV)",
    description: "Order count, total revenue, and average non-cancelled order value.",
    sql: `
      WITH order_totals AS (
        SELECT
          o.id,
          SUM(oi.quantity * oi.unit_price_pkr) AS order_total_pkr
        FROM public.orders o
        JOIN public.order_items oi
          ON oi.org_id = o.org_id AND oi.order_id = o.id
        WHERE o.org_id = $1 AND o.status <> 'cancelled'
        GROUP BY o.id
      )
      SELECT
        COUNT(*)::int AS order_count,
        ROUND(COALESCE(SUM(order_total_pkr), 0), 2)::float8 AS total_revenue_pkr,
        ROUND(COALESCE(AVG(order_total_pkr), 0), 2)::float8 AS average_order_value_pkr
      FROM order_totals
    `,
  },
  order_status_breakdown: {
    title: "Order Status Breakdown",
    description: "Count and total value of orders by fulfillment status.",
    sql: `
      SELECT
        o.status,
        COUNT(DISTINCT o.id)::int AS order_count,
        ROUND(SUM(oi.quantity * oi.unit_price_pkr), 2)::float8 AS value_pkr
      FROM public.orders o
      JOIN public.order_items oi
        ON oi.org_id = o.org_id AND oi.order_id = o.id
      WHERE o.org_id = $1
      GROUP BY o.status
      ORDER BY order_count DESC, o.status ASC
    `,
  },
  repeat_customers: {
    title: "Repeat Customers (2+ Orders)",
    description: "Customers who placed at least two non-cancelled orders.",
    sql: `
      SELECT
        cu.id AS customer_id,
        cu.name AS customer_name,
        cu.city,
        COUNT(DISTINCT o.id)::int AS order_count,
        MIN(o.order_date)::text AS first_order_date,
        MAX(o.order_date)::text AS last_order_date
      FROM public.customers cu
      JOIN public.orders o
        ON o.org_id = cu.org_id AND o.customer_id = cu.id
      WHERE cu.org_id = $1 AND o.status <> 'cancelled'
      GROUP BY cu.id, cu.name, cu.city
      HAVING COUNT(DISTINCT o.id) >= 2
      ORDER BY order_count DESC, cu.name ASC
    `,
  },
  price_variance_vs_catalog: {
    title: "Historical Sale Price vs. Current Catalog Price",
    description: "Shows why unit_price_pkr is kept on order_items as a deliberate copy on purpose.",
    sql: `
      SELECT
        p.sku,
        p.name AS product_name,
        p.catalog_price_pkr::float8 AS current_catalog_price_pkr,
        MIN(oi.unit_price_pkr)::float8 AS min_sold_price_pkr,
        MAX(oi.unit_price_pkr)::float8 AS max_sold_price_pkr,
        COUNT(*) FILTER (WHERE oi.unit_price_pkr <> p.catalog_price_pkr)::int AS lines_different_from_catalog
      FROM public.products p
      JOIN public.order_items oi
        ON oi.org_id = p.org_id AND oi.product_id = p.id
      WHERE p.org_id = $1
      GROUP BY p.sku, p.name, p.catalog_price_pkr
      ORDER BY lines_different_from_catalog DESC, p.sku ASC
    `,
  },
  quarterly_summary: {
    title: "Quarterly Sales Summary",
    description: "Non-cancelled order count, units sold, and revenue per quarter.",
    sql: `
      SELECT
        EXTRACT(YEAR FROM o.order_date)::int || '-Q' || EXTRACT(QUARTER FROM o.order_date)::int AS quarter,
        COUNT(DISTINCT o.id)::int AS order_count,
        SUM(oi.quantity)::int AS units_sold,
        ROUND(SUM(oi.quantity * oi.unit_price_pkr), 2)::float8 AS revenue_pkr
      FROM public.orders o
      JOIN public.order_items oi
        ON oi.org_id = o.org_id AND oi.order_id = o.id
      WHERE o.org_id = $1 AND o.status <> 'cancelled'
      GROUP BY 1
      ORDER BY 1 ASC
    `,
  },
};

export interface SchemaTableSummary {
  table: string;
  primaryKey: string[];
  foreignKeys: string[];
  columns: Array<{ name: string; type: string; nullable: boolean }>;
}

const TARGET_TABLES = [
  "customers",
  "categories",
  "products",
  "orders",
  "order_items",
] as const;

export async function describeSchemaFromDb(client: Client): Promise<{
  tables: SchemaTableSummary[];
  designNotes: string[];
}> {
  const colsRes = await client.query<{
    table_name: string;
    column_name: string;
    data_type: string;
    is_nullable: string;
  }>(
    `SELECT table_name, column_name, data_type, is_nullable
     FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = ANY($1::text[])
     ORDER BY table_name, ordinal_position`,
    [TARGET_TABLES]
  );

  const pkRes = await client.query<{
    table_name: string;
    column_name: string;
  }>(
    `SELECT tc.table_name, kcu.column_name
     FROM information_schema.table_constraints tc
     JOIN information_schema.key_column_usage kcu
       ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema
     WHERE tc.table_schema = 'public'
       AND tc.constraint_type = 'PRIMARY KEY'
       AND tc.table_name = ANY($1::text[])
     ORDER BY tc.table_name, kcu.ordinal_position`,
    [TARGET_TABLES]
  );

  const fkRes = await client.query<{
    table_name: string;
    constraint_name: string;
    columns: string;
    ref_table: string;
  }>(
    `SELECT
       tc.table_name,
       tc.constraint_name,
       STRING_AGG(kcu.column_name, ', ' ORDER BY kcu.ordinal_position) AS columns,
       MAX(ccu.table_name) AS ref_table
     FROM information_schema.table_constraints tc
     JOIN information_schema.key_column_usage kcu
       ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema
     JOIN information_schema.constraint_column_usage ccu
       ON tc.constraint_name = ccu.constraint_name AND tc.table_schema = ccu.table_schema
     WHERE tc.table_schema = 'public'
       AND tc.constraint_type = 'FOREIGN KEY'
       AND tc.table_name = ANY($1::text[])
     GROUP BY tc.table_name, tc.constraint_name
     ORDER BY tc.table_name, tc.constraint_name`,
    [TARGET_TABLES]
  );

  const tables: SchemaTableSummary[] = TARGET_TABLES.map((table) => ({
    table,
    primaryKey: pkRes.rows
      .filter((r) => r.table_name === table)
      .map((r) => r.column_name),
    foreignKeys: fkRes.rows
      .filter((r) => r.table_name === table)
      .map((r) => `(${r.columns}) -> ${r.ref_table}`),
    columns: colsRes.rows
      .filter((r) => r.table_name === table)
      .map((r) => ({
        name: r.column_name,
        type: r.data_type,
        nullable: r.is_nullable === "YES",
      })),
  }));

  return {
    tables,
    designNotes: [
      "3NF schema: customers, categories, products, orders, and order_items store each fact once.",
      "Multi-tenant keys: every PRIMARY KEY and FOREIGN KEY includes org_id so no row can link across companies.",
      "Copy on purpose: order_items.unit_price_pkr preserves historical invoice prices when products.catalog_price_pkr changes.",
    ],
  };
}

export async function runBusinessQuestion(
  client: Client,
  orgId: string,
  question: BusinessQuestion
): Promise<{
  question: BusinessQuestion;
  title: string;
  description: string;
  rowCount: number;
  rows: Array<Record<string, unknown>>;
}> {
  const def = FIXED_BUSINESS_QUERIES[question];
  const res = await client.query<Record<string, unknown>>(def.sql, [orgId]);
  return {
    question,
    title: def.title,
    description: def.description,
    rowCount: res.rows.length,
    rows: res.rows,
  };
}

export async function runDesignComparison(
  client: Client,
  orgId: string,
  comparison: DesignComparison
): Promise<{
  comparison: DesignComparison;
  anomalyType: string;
  explanation: string;
  flatResult: Array<Record<string, unknown>>;
  normalizedResult: Array<Record<string, unknown>>;
}> {
  if (comparison === "customer_cities") {
    const flat = await client.query<Record<string, unknown>>(
      `SELECT customer_name, ARRAY_AGG(DISTINCT customer_city ORDER BY customer_city) AS cities, COUNT(*)::int AS row_count
       FROM staging.flat_sales
       WHERE org_id = $1
       GROUP BY customer_name
       HAVING COUNT(DISTINCT customer_city) > 1
       ORDER BY customer_name`,
      [orgId]
    );
    const norm = await client.query<Record<string, unknown>>(
      `SELECT name AS customer_name, ARRAY[city] AS cities, 1::int AS row_count
       FROM public.customers
       WHERE org_id = $1 AND name = ANY(
         SELECT customer_name FROM staging.flat_sales WHERE org_id = $1
         GROUP BY customer_name HAVING COUNT(DISTINCT customer_city) > 1
       )
       ORDER BY name`,
      [orgId]
    );
    return {
      comparison,
      anomalyType: "Update Anomaly (3NF violation)",
      explanation:
        "In staging.flat_sales, Karachi Foods moved warehouses mid-year, so older rows still say 'Karachi' while newer rows say 'Karachi (Korangi)'. In 3NF, public.customers stores each customer's city once.",
      flatResult: flat.rows,
      normalizedResult: norm.rows,
    };
  }

  if (comparison === "multi_item_lines") {
    const flat = await client.query<Record<string, unknown>>(
      `SELECT order_code, product_sku, product_name, quantity, unit_price_pkr::float8 AS unit_price_pkr
       FROM staging.flat_sales
       WHERE org_id = $1 AND product_sku LIKE '%,%'
       ORDER BY order_code`,
      [orgId]
    );
    const norm = await client.query<Record<string, unknown>>(
      `SELECT oi.order_id AS order_code, oi.line_number, p.sku AS product_sku, p.name AS product_name, oi.quantity, oi.unit_price_pkr::float8 AS unit_price_pkr
       FROM public.order_items oi
       JOIN public.products p ON p.org_id = oi.org_id AND p.id = oi.product_id
       WHERE oi.org_id = $1 AND oi.order_id IN (
         SELECT order_code FROM staging.flat_sales WHERE org_id = $1 AND product_sku LIKE '%,%'
       )
       ORDER BY oi.order_id, oi.line_number`,
      [orgId]
    );
    return {
      comparison,
      anomalyType: "Non-Atomic Cell (1NF violation)",
      explanation:
        "In staging.flat_sales, ORD-2026-005 and ORD-2026-015 packed two products into comma-separated cells, making per-product joins and revenue sums wrong. In 1NF/3NF, each product is its own row in public.order_items.",
      flatResult: flat.rows,
      normalizedResult: norm.rows,
    };
  }

  if (comparison === "product_prices") {
    const flat = await client.query<Record<string, unknown>>(
      `SELECT product_sku, product_name, ARRAY_AGG(DISTINCT unit_price_pkr::float8 ORDER BY unit_price_pkr::float8) AS prices_in_flat_table
       FROM staging.flat_sales
       WHERE org_id = $1 AND product_sku NOT LIKE '%,%'
       GROUP BY product_sku, product_name
       HAVING COUNT(DISTINCT unit_price_pkr) > 1
       ORDER BY product_sku`,
      [orgId]
    );
    const norm = await client.query<Record<string, unknown>>(
      `SELECT p.sku AS product_sku, p.name AS product_name, p.catalog_price_pkr::float8 AS current_catalog_price_pkr,
              ARRAY_AGG(DISTINCT oi.unit_price_pkr::float8 ORDER BY oi.unit_price_pkr::float8) AS historical_sale_prices_pkr
       FROM public.products p
       JOIN public.order_items oi ON oi.org_id = p.org_id AND oi.product_id = p.id
       WHERE p.org_id = $1
       GROUP BY p.sku, p.name, p.catalog_price_pkr
       HAVING COUNT(DISTINCT oi.unit_price_pkr) > 1
       ORDER BY p.sku`,
      [orgId]
    );
    return {
      comparison,
      anomalyType: "Catalog Price vs. Historical Sale Price (Deliberate Copy on Purpose)",
      explanation:
        "In staging.flat_sales, you cannot tell which price is the current catalog price vs. an old invoice price. In 3NF, public.products holds one current catalog_price_pkr while public.order_items deliberately keeps unit_price_pkr as a historical copy.",
      flatResult: flat.rows,
      normalizedResult: norm.rows,
    };
  }

  // order_totals
  const flat = await client.query<Record<string, unknown>>(
    `SELECT
       COUNT(DISTINCT order_code)::int AS order_count,
       COUNT(*)::int AS line_count,
       ROUND(SUM(quantity * unit_price_pkr), 2)::float8 AS total_revenue_pkr
     FROM staging.flat_sales
     WHERE org_id = $1 AND order_status <> 'cancelled'`,
    [orgId]
  );
  const norm = await client.query<Record<string, unknown>>(
    `SELECT
       COUNT(DISTINCT o.id)::int AS order_count,
       COUNT(*)::int AS line_count,
       ROUND(SUM(oi.quantity * oi.unit_price_pkr), 2)::float8 AS total_revenue_pkr
     FROM public.orders o
     JOIN public.order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.id
     WHERE o.org_id = $1 AND o.status <> 'cancelled'`,
    [orgId]
  );
  return {
    comparison,
    anomalyType: "Line-Item Split Consistency Check",
    explanation:
      "Total revenue matches between flat_sales and the 3NF tables, while line_count increases by 2 because the two multi-product cells (ORD-2026-005 and ORD-2026-015) were cleanly split into atomic order_items rows.",
    flatResult: flat.rows,
    normalizedResult: norm.rows,
  };
}

export const GetSalesKpisInputSchema = z.object({
  dateFrom: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "dateFrom must be YYYY-MM-DD")
    .optional()
    .describe("Optional inclusive start date (YYYY-MM-DD)."),
  dateTo: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "dateTo must be YYYY-MM-DD")
    .optional()
    .describe("Optional inclusive end date (YYYY-MM-DD)."),
  periodLabel: z
    .string()
    .max(60)
    .optional()
    .describe("Human-readable label for the period, e.g. 'Last Quarter' or 'Last 30 Days'."),
  includeOperations: z
    .boolean()
    .optional()
    .default(true)
    .describe("Include pending import count from Neon and current draft order status."),
});

export type GetSalesKpisInput = z.infer<typeof GetSalesKpisInputSchema>;

export interface SalesKpisResult {
  periodLabel: string;
  dateFrom: string | null;
  dateTo: string | null;
  revenuePkr: number;
  orderCount: number;
  avgOrderValuePkr: number;
  fulfillmentRatePct: number;
  forecastNextQuarterPkr: number;
  topCustomer: string | null;
  topProduct: string | null;
  pendingImports: number;
}

/**
 * Computes server-side KPI totals, fulfillment rate, run-rate forecast,
 * and pending import count for the signed-in company without sending raw order rows.
 */
export async function getSalesKpis(
  client: Client,
  orgId: string,
  input: GetSalesKpisInput
): Promise<SalesKpisResult> {
  const dateFrom = input.dateFrom ?? null;
  const dateTo = input.dateTo ?? null;

  const totalsRes = await client.query<{
    order_count: number;
    fulfilled_count: number;
    revenue_pkr: number;
  }>(
    `SELECT
       COUNT(DISTINCT CASE WHEN o.status <> 'cancelled' THEN o.id END)::int AS order_count,
       COUNT(DISTINCT CASE WHEN o.status IN ('delivered', 'confirmed', 'shipped') THEN o.id END)::int AS fulfilled_count,
       COALESCE(ROUND(SUM(CASE WHEN o.status <> 'cancelled' THEN oi.quantity * oi.unit_price_pkr ELSE 0 END), 2), 0)::float8 AS revenue_pkr
     FROM public.orders o
     LEFT JOIN public.order_items oi
       ON oi.org_id = o.org_id AND oi.order_id = o.id
     WHERE o.org_id = $1
       AND ($2::date IS NULL OR o.order_date >= $2::date)
       AND ($3::date IS NULL OR o.order_date <= $3::date)`,
    [orgId, dateFrom, dateTo]
  );

  const row = totalsRes.rows[0] ?? {
    order_count: 0,
    fulfilled_count: 0,
    revenue_pkr: 0,
  };
  const orderCount = Number(row.order_count ?? 0);
  const fulfilledCount = Number(row.fulfilled_count ?? 0);
  const revenuePkr = Number(row.revenue_pkr ?? 0);
  const avgOrderValuePkr = orderCount > 0 ? Math.round(revenuePkr / orderCount) : 0;
  const fulfillmentRatePct =
    orderCount > 0 ? Math.round((fulfilledCount / orderCount) * 100) : 0;

  const topCustRes = await client.query<{ name: string }>(
    `SELECT cu.name
     FROM public.customers cu
     JOIN public.orders o ON o.org_id = cu.org_id AND o.customer_id = cu.id
     JOIN public.order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.id
     WHERE cu.org_id = $1 AND o.status <> 'cancelled'
       AND ($2::date IS NULL OR o.order_date >= $2::date)
       AND ($3::date IS NULL OR o.order_date <= $3::date)
     GROUP BY cu.id, cu.name
     ORDER BY SUM(oi.quantity * oi.unit_price_pkr) DESC
     LIMIT 1`,
    [orgId, dateFrom, dateTo]
  );

  const topProdRes = await client.query<{ name: string }>(
    `SELECT p.name
     FROM public.products p
     JOIN public.order_items oi ON oi.org_id = p.org_id AND oi.product_id = p.id
     JOIN public.orders o ON o.org_id = oi.org_id AND o.id = oi.order_id
     WHERE p.org_id = $1 AND o.status <> 'cancelled'
       AND ($2::date IS NULL OR o.order_date >= $2::date)
       AND ($3::date IS NULL OR o.order_date <= $3::date)
     GROUP BY p.id, p.name
     ORDER BY SUM(oi.quantity * oi.unit_price_pkr) DESC
     LIMIT 1`,
    [orgId, dateFrom, dateTo]
  );

  let pendingImports = 0;
  if (input.includeOperations !== false) {
    const impRes = await client.query<{ pending_count: number }>(
      `SELECT COUNT(*)::int AS pending_count
       FROM public.imports
       WHERE org_id = $1 AND status IN ('queued', 'processing')`,
      [orgId]
    );
    pendingImports = Number(impRes.rows[0]?.pending_count ?? 0);
  }

  return {
    periodLabel: input.periodLabel ?? (dateFrom || dateTo ? "Selected Period" : "All Time"),
    dateFrom,
    dateTo,
    revenuePkr,
    orderCount,
    avgOrderValuePkr,
    fulfillmentRatePct,
    forecastNextQuarterPkr: Math.round(revenuePkr * 1.05),
    topCustomer: topCustRes.rows[0]?.name ?? null,
    topProduct: topProdRes.rows[0]?.name ?? null,
    pendingImports,
  };
}
