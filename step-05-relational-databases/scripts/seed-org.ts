import { connectScriptClient, loadDatabaseUrl } from "./pg-connect";

async function main() {
  const targetOrgId = process.argv[2]?.trim();
  if (!targetOrgId) {
    throw new Error("Usage: npm run pg:seed-org -- <org_id>");
  }

  const client = await connectScriptClient(loadDatabaseUrl());
  try {
    await client.query("BEGIN");

    await client.query(
      `INSERT INTO public.customers (org_id, id, name, email, city)
       SELECT $1, id, name, email, city
       FROM public.customers WHERE org_id = 'demo_stockroom'
       ON CONFLICT DO NOTHING`,
      [targetOrgId]
    );

    await client.query(
      `INSERT INTO public.categories (org_id, id, name, tax_rate_pct)
       SELECT $1, id, name, tax_rate_pct
       FROM public.categories WHERE org_id = 'demo_stockroom'
       ON CONFLICT DO NOTHING`,
      [targetOrgId]
    );

    await client.query(
      `INSERT INTO public.products (org_id, id, category_id, sku, name, catalog_price_pkr, active)
       SELECT $1, id, category_id, sku, name, catalog_price_pkr, active
       FROM public.products WHERE org_id = 'demo_stockroom'
       ON CONFLICT DO NOTHING`,
      [targetOrgId]
    );

    await client.query(
      `INSERT INTO public.orders (org_id, id, customer_id, order_date, status, notes)
       SELECT $1, id, customer_id, order_date, status, notes
       FROM public.orders WHERE org_id = 'demo_stockroom'
       ON CONFLICT DO NOTHING`,
      [targetOrgId]
    );

    await client.query(
      `INSERT INTO public.order_items (org_id, order_id, line_number, product_id, quantity, unit_price_pkr)
       SELECT $1, order_id, line_number, product_id, quantity, unit_price_pkr
       FROM public.order_items WHERE org_id = 'demo_stockroom'
       ON CONFLICT DO NOTHING`,
      [targetOrgId]
    );

    const existingFlat = await client.query<{ count: string }>(
      "SELECT COUNT(*)::text AS count FROM staging.flat_sales WHERE org_id = $1",
      [targetOrgId]
    );
    if (Number(existingFlat.rows[0]?.count ?? 0) === 0) {
      const maxRow = await client.query<{ max_id: string }>(
        "SELECT COALESCE(MAX(row_id), 0)::text AS max_id FROM staging.flat_sales"
      );
      const offset = Number(maxRow.rows[0]?.max_id ?? 0);
      await client.query(
        `INSERT INTO staging.flat_sales (
           row_id, org_id, order_code, order_date, order_status,
           customer_code, customer_name, customer_email, customer_city,
           product_sku, product_name, category_name, category_tax_pct,
           quantity, unit_price_pkr
         )
         SELECT
           row_id + $2, $1, order_code, order_date, order_status,
           customer_code, customer_name, customer_email, customer_city,
           product_sku, product_name, category_name, category_tax_pct,
           quantity, unit_price_pkr
         FROM staging.flat_sales
         WHERE org_id = 'demo_stockroom'`,
        [targetOrgId, offset]
      );
    }

    await client.query("COMMIT");
    console.log(`Seeded sales data for company ${targetOrgId} OK.`);
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error("Seed failed:", err);
  process.exit(1);
});
