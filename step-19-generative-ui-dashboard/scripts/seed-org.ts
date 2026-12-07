import { connectScriptClient, loadDatabaseUrl } from "./pg-connect";

async function main() {
  const targetOrgId = process.argv[2]?.trim();
  if (!targetOrgId) {
    throw new Error("Usage: npm run pg:seed-org -- <org_id>");
  }

  const client = await connectScriptClient(loadDatabaseUrl());
  try {
    // Under FORCE ROW LEVEL SECURITY, even the owner must set app.tenant_id to read/write.
    // Read demo_stockroom rows first, then insert under targetOrgId.
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', 'demo_stockroom', true)");
    const customers = (
      await client.query<{ id: string; name: string; email: string; city: string }>(
        "SELECT id, name, email, city FROM public.customers WHERE org_id = 'demo_stockroom'"
      )
    ).rows;
    const categories = (
      await client.query<{ id: string; name: string; tax_rate_pct: string }>(
        "SELECT id, name, tax_rate_pct::text AS tax_rate_pct FROM public.categories WHERE org_id = 'demo_stockroom'"
      )
    ).rows;
    const products = (
      await client.query<{
        id: string;
        category_id: string;
        sku: string;
        name: string;
        catalog_price_pkr: string;
        active: boolean;
      }>(
        "SELECT id, category_id, sku, name, catalog_price_pkr::text AS catalog_price_pkr, active FROM public.products WHERE org_id = 'demo_stockroom'"
      )
    ).rows;
    const orders = (
      await client.query<{
        id: string;
        customer_id: string;
        order_date: string;
        status: string;
        notes: string | null;
      }>(
        "SELECT id, customer_id, order_date::text AS order_date, status, notes FROM public.orders WHERE org_id = 'demo_stockroom'"
      )
    ).rows;
    const items = (
      await client.query<{
        order_id: string;
        line_number: number;
        product_id: string;
        quantity: number;
        unit_price_pkr: string;
      }>(
        "SELECT order_id, line_number, product_id, quantity, unit_price_pkr::text AS unit_price_pkr FROM public.order_items WHERE org_id = 'demo_stockroom'"
      )
    ).rows;

    await client.query("SELECT set_config('app.tenant_id', $1, true)", [targetOrgId]);

    for (const c of customers) {
      await client.query(
        "INSERT INTO public.customers (org_id, id, name, email, city) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING",
        [targetOrgId, c.id, c.name, c.email, c.city]
      );
    }
    for (const cat of categories) {
      await client.query(
        "INSERT INTO public.categories (org_id, id, name, tax_rate_pct) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING",
        [targetOrgId, cat.id, cat.name, cat.tax_rate_pct]
      );
    }
    for (const p of products) {
      await client.query(
        "INSERT INTO public.products (org_id, id, category_id, sku, name, catalog_price_pkr, active) VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT DO NOTHING",
        [targetOrgId, p.id, p.category_id, p.sku, p.name, p.catalog_price_pkr, p.active]
      );
    }
    for (const o of orders) {
      await client.query(
        "INSERT INTO public.orders (org_id, id, customer_id, order_date, status, notes) VALUES ($1, $2, $3, $4::date, $5, $6) ON CONFLICT DO NOTHING",
        [targetOrgId, o.id, o.customer_id, o.order_date, o.status, o.notes]
      );
    }
    for (const it of items) {
      await client.query(
        "INSERT INTO public.order_items (org_id, order_id, line_number, product_id, quantity, unit_price_pkr) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING",
        [targetOrgId, it.order_id, it.line_number, it.product_id, it.quantity, it.unit_price_pkr]
      );
    }

    await client.query("COMMIT");
    console.log(`Seeded forced-RLS sales data for company ${targetOrgId} OK.`);
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error("Seed failed:", err);
  process.exit(1);
});
