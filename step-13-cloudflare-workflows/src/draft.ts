import type { Client } from "pg";
import { z } from "zod";
import { CreateOrderInputSchema, createOrder } from "./order-queries";
import type { Draft } from "./user-state";

export const AddToDraftInputSchema = z.object({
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
    .describe("Whole number of units to add to the draft."),
  customerId: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .optional()
    .describe("Optional customer ID for the draft, e.g. 'CUST-01'. Can be set or changed on any call."),
  notes: z
    .string()
    .trim()
    .max(500)
    .optional()
    .describe("Optional short order note (max 500 characters)."),
});

export type LookupResult =
  | {
      ok: true;
      product: { id: string; name: string; price: number };
      customer: { id: string; name: string } | null;
    }
  | { ok: false; error: string };

/**
 * Checks, inside the signed-in company's tenant transaction, that the product
 * (and the customer, if given) exist. The same "not found" wording is used
 * whether a row is missing or belongs to another company.
 */
export async function lookupDraftEntry(
  client: Client,
  orgId: string,
  productId: string,
  customerId?: string
): Promise<LookupResult> {
  const productRes = await client.query<{
    id: string;
    name: string;
    catalog_price_pkr: string;
  }>(
    `SELECT id, name, catalog_price_pkr::text AS catalog_price_pkr
     FROM public.products
     WHERE org_id = $1 AND id = $2 AND active = TRUE
     LIMIT 1`,
    [orgId, productId]
  );
  const product = productRes.rows[0];
  if (!product) {
    return {
      ok: false,
      error: `Product "${productId}" was not found. Use find_products or open_order_form to see available product IDs.`,
    };
  }

  let customer: { id: string; name: string } | null = null;
  if (customerId) {
    const customerRes = await client.query<{ id: string; name: string }>(
      `SELECT id, name FROM public.customers WHERE org_id = $1 AND id = $2 LIMIT 1`,
      [orgId, customerId]
    );
    customer = customerRes.rows[0] ?? null;
    if (!customer) {
      return {
        ok: false,
        error: `Customer "${customerId}" was not found. Use open_order_form to see available customer IDs.`,
      };
    }
  }

  return {
    ok: true,
    product: {
      id: product.id,
      name: product.name,
      price: Number(product.catalog_price_pkr),
    },
    customer,
  };
}

/** Deterministic order ID for one draft, so a retried submit never creates a second order. */
export function draftOrderId(draft: Pick<Draft, "draftId" | "createdAt">): string {
  const year = new Date(draft.createdAt).toISOString().slice(0, 4);
  const token = draft.draftId.replace(/-/g, "").slice(0, 8).toUpperCase();
  return `ORD-${year}-D${token}`;
}

export type SubmitDraftResult =
  | {
      ok: true;
      alreadySubmitted: boolean;
      orderId: string;
      customerName: string;
      orderDate: string;
      totalPkr: number;
      lineCount: number;
    }
  | { ok: false; error: string };

/**
 * Writes the draft to Neon through the existing create_order logic. Idempotent:
 * the order ID comes from the draft, so if the order was already saved (for
 * example the network failed before the draft was cleared) a retry returns the
 * saved order instead of creating a duplicate.
 */
export async function submitDraftOrder(
  client: Client,
  orgId: string,
  draft: Draft
): Promise<SubmitDraftResult> {
  if (!draft.customerId) {
    return {
      ok: false,
      error:
        "The draft has no customer yet. Call add_to_draft with a customerId (for example from open_order_form), then submit again.",
    };
  }
  if (draft.items.length === 0) {
    return { ok: false, error: "The draft is empty. Add items with add_to_draft first." };
  }

  const orderId = draftOrderId(draft);

  const existing = await client.query<{
    id: string;
    order_date: string;
    customer_name: string;
    line_count: number;
    total_pkr: number;
  }>(
    `SELECT o.id,
            o.order_date::text AS order_date,
            c.name AS customer_name,
            COUNT(oi.line_number)::int AS line_count,
            ROUND(COALESCE(SUM(oi.quantity * oi.unit_price_pkr), 0), 2)::float8 AS total_pkr
     FROM public.orders o
     JOIN public.customers c ON c.org_id = o.org_id AND c.id = o.customer_id
     LEFT JOIN public.order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.id
     WHERE o.org_id = $1 AND o.id = $2
     GROUP BY o.id, o.order_date, c.name`,
    [orgId, orderId]
  );
  const found = existing.rows[0];
  if (found) {
    return {
      ok: true,
      alreadySubmitted: true,
      orderId: found.id,
      customerName: found.customer_name,
      orderDate: found.order_date,
      totalPkr: found.total_pkr,
      lineCount: found.line_count,
    };
  }

  const orderDate = new Date(draft.createdAt).toISOString().slice(0, 10);
  const input = CreateOrderInputSchema.parse({
    customerId: draft.customerId,
    orderDate,
    ...(draft.notes ? { notes: draft.notes } : {}),
    items: draft.items.map((i) => ({
      productId: i.productId,
      quantity: i.quantity,
    })),
  });

  const created = await createOrder(client, orgId, input, { orderId });
  if (!created.ok) return created;

  return {
    ok: true,
    alreadySubmitted: false,
    orderId: created.order.orderId,
    customerName: created.order.customerName,
    orderDate: created.order.orderDate,
    totalPkr: created.order.totalPkr,
    lineCount: created.order.items.length,
  };
}
