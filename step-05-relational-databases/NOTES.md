Live MCP URL: https://learn-mcp-step-05.muhammadusmangm.workers.dev/mcp

# Step 05: Relational Databases and Normal Forms with Neon — Notes

## Setup, Migrations, Seed, and Deploy

1. In Neon Console, create a branch named **`step-05`** and copy its Postgres connection string.
2. Create Step 05's own D1 auth database:
   ```bash
   nvm use
   cd step-05-relational-databases
   npx wrangler d1 create learn-mcp-step-05-auth
   ```
   Update `wrangler.jsonc` so `AUTH_DB` uses the new `database_id`.
3. Create local `.dev.vars` from `.dev.vars.example` (never commit `.dev.vars`) with `DATABASE_URL` and `BETTER_AUTH_SECRET`, then apply migrations:
   ```bash
   npm run db:migrate:remote   # D1 auth schema
   npm run pg:migrate          # Neon Postgres 001..004 migrations
   ```
4. Set production secrets and deploy:
   ```bash
   openssl rand -base64 32
   npx wrangler secret put BETTER_AUTH_SECRET
   npx wrangler secret put DATABASE_URL
   npm run deploy
   ```
5. After signing in from Claude/ChatGPT (which creates your personal company `org_...`), seed sample sales rows into your company:
   ```bash
   npm run pg:seed-org -- <your-org-id>
   ```

## Normalization Walkthrough (Flat Spreadsheet → 1NF → 2NF → 3NF)

1. **Flat Spreadsheet (`001_staging_flat_sales.sql` → `staging.flat_sales`)**
   - Stores one row per order line repeating customer details, product details, and category tax rates.
   - **Update anomaly:** Karachi Foods moved warehouses mid-year, leaving early rows as `Karachi` and later rows as `Karachi (Korangi)`.
   - **Insert anomaly:** You cannot add a new customer or product until they appear on an order.
   - **Delete anomaly:** Deleting the last order for a customer or product erases that customer or product completely.

2. **First Normal Form — 1NF (`002_normalize_1nf.sql` → `staging.sales_1nf`)**
   - **Rule:** Every cell holds one atomic value; no comma-separated repeating groups.
   - **Fix:** Rows 6 (`ORD-2026-005`) and 17 (`ORD-2026-015`) packed two products into `product_sku`, `product_name`, and `category_name`; split into atomic `(org_id, order_code, line_number)` rows.

3. **Second Normal Form — 2NF (`003_normalize_2nf.sql`)**
   - **Rule:** With composite PK `(org_id, order_code, line_number)`, every non-key column must depend on the **whole** key, not part of it.
   - **Fix:** Moved order-level columns (`order_date`, `order_status`, customer fields) to `orders_2nf` and product-level columns to `products_2nf`.
   - **Deliberate copy on purpose:** `unit_price_pkr` stays on `order_items` so historical invoices never change when `products.catalog_price_pkr` is updated later.

4. **Third Normal Form — 3NF (`004_normalize_3nf.sql`)**
   - **Rule:** No non-key column may depend on another non-key column (no transitive dependencies).
   - **Fix:** Extracted `customers` (removing transitive dependency on `customer_code`) and `categories` (removing `tax_rate_pct` dependency on `category_name`).
   - **Multi-tenancy:** Every table includes `org_id` in its `PRIMARY KEY` (`(org_id, id)`) and every `FOREIGN KEY`, making cross-tenant links impossible at the database level.

## Entity-Relationship Diagram (3NF)

```mermaid
erDiagram
    customers ||--o{ orders : places
    categories ||--o{ products : classifies
    orders ||--|{ order_items : contains
    products ||--o{ order_items : "ordered as"

    customers {
        text org_id PK
        text id PK
        text name
        text email
        text city
    }
    categories {
        text org_id PK
        text id PK
        text name
        numeric tax_rate_pct
    }
    products {
        text org_id PK
        text id PK
        text category_id FK
        text sku
        text name
        numeric catalog_price_pkr
    }
    orders {
        text org_id PK
        text id PK
        text customer_id FK
        date order_date
        text status
    }
    order_items {
        text org_id PK,FK
        text order_id PK,FK
        int line_number PK
        text product_id FK
        int quantity
        numeric unit_price_pkr
    }
```

## Test Prompts (Claude & ChatGPT)
1. *"Explain the Stockroom sales database schema and why `unit_price_pkr` is stored on `order_items`."*
2. *"Who are our best customers and what are our top products by revenue?"*
3. *"Show me our monthly revenue trend and order status breakdown."*
4. *"Why did the old spreadsheet give Karachi Foods two different cities? Compare the old flat table against the normalized schema."*

## In My Words
Now Stcokroom lets plain business questions about your company's sales such as best customers, top products or monthly revenue and gets answers from a real Postgres database. It also shows how that database that is being used is organized while running pre approved queries.

## Reflection
- **What I learned:** How to connect a remote MCP server to Neon Postgres and organize sales data into related 3NF tables so facts like a customer's city are stored once while old invoice prices are preserved.
- **What was hard and how I got past it:** Letting an AI query the database safely, so I allowed only ten pre-reviewed queries instead of free-form SQL and scoped the data to the signed-in company.
- **What I will learn next on my own:** To improve query performance with indexes and test that one company can never see another company's data.
