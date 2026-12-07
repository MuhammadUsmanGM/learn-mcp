import type { Client } from "pg";
import { z } from "zod";
import { forTenant } from "./db";
import { CreateOrderInputSchema, createOrder } from "./order-queries";
import {
  type TenantContext,
  type TenantDbBinding,
  type TenantEnvelope,
  type TenantTier,
  createTenantEnvelope,
  resolveTenantContext,
} from "./tenant";

export const IMPORT_BATCH_SIZE = 50;
export const MAX_IMPORT_CSV_BYTES = 256 * 1024;
export const MAX_IMPORT_ROWS = 1000;
export const IMPORT_QUEUE_NAME = "learn-mcp-step-20-order-imports";
export const IMPORT_DLQ_NAME = "learn-mcp-step-20-order-imports-dlq";

export const BulkImportOrdersInputSchema = z.object({
  csv: z
    .string()
    .min(1, "csv text is required.")
    .describe(
      "CSV text with header `customerId,productId,quantity,orderDate,notes` (orderDate and notes are optional). Max 1,000 rows / 256 KB."
    ),
});

export const GetImportStatusInputSchema = z.object({
  importId: z
    .string()
    .trim()
    .min(1, "importId is required.")
    .max(80)
    .describe("The importId returned by bulk_import_orders."),
});

export interface ParsedImportRow {
  rowNumber: number;
  customerId: string;
  productId: string;
  quantityRaw: string;
  orderDate?: string;
  notes?: string;
}

export interface OrderImportMessage {
  importId: string;
  batchIndex: number;
  rows: ParsedImportRow[];
  tenant: TenantEnvelope;
}

/**
 * Splits a single CSV line respecting double-quoted fields and escaped quotes ("").
 */
function splitCsvLine(line: string): string[] {
  const fields: string[] = [];
  let current = "";
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        current += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      fields.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  fields.push(current.trim());
  return fields;
}

export function parseImportCsv(
  csv: string
):
  | { ok: true; rows: ParsedImportRow[] }
  | { ok: false; error: string } {
  if (Buffer.byteLength(csv, "utf8") > MAX_IMPORT_CSV_BYTES) {
    return {
      ok: false,
      error: `CSV exceeds the ${MAX_IMPORT_CSV_BYTES / 1024} KB limit for inline tool arguments. Split the file into smaller imports.`,
    };
  }

  const lines = csv
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (lines.length < 2) {
    return {
      ok: false,
      error:
        "CSV must include a header row (`customerId,productId,quantity,orderDate,notes`) and at least one data row.",
    };
  }

  const header = splitCsvLine(lines[0]).map((h) => h.toLowerCase());
  const customerIdx = header.indexOf("customerid");
  const productIdx = header.indexOf("productid");
  const qtyIdx = header.indexOf("quantity");
  const dateIdx = header.indexOf("orderdate");
  const notesIdx = header.indexOf("notes");

  if (customerIdx === -1 || productIdx === -1 || qtyIdx === -1) {
    return {
      ok: false,
      error:
        "Invalid CSV header. Required columns: customerId, productId, quantity (optional: orderDate, notes).",
    };
  }

  const dataLines = lines.slice(1);
  if (dataLines.length > MAX_IMPORT_ROWS) {
    return {
      ok: false,
      error: `CSV has ${dataLines.length} rows, exceeding the ${MAX_IMPORT_ROWS}-row limit per call.`,
    };
  }

  const rows: ParsedImportRow[] = dataLines.map((line, i) => {
    const cols = splitCsvLine(line);
    return {
      rowNumber: i + 1,
      customerId: cols[customerIdx] ?? "",
      productId: cols[productIdx] ?? "",
      quantityRaw: cols[qtyIdx] ?? "",
      orderDate: dateIdx >= 0 && cols[dateIdx] ? cols[dateIdx] : undefined,
      notes: notesIdx >= 0 && cols[notesIdx] ? cols[notesIdx] : undefined,
    };
  });

  return { ok: true, rows };
}

export function chunkRows<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

/**
 * Deterministic order ID per (importId, rowNumber) so at-least-once queue
 * redeliveries never create duplicate orders.
 */
export function importOrderId(importId: string, rowNumber: number): string {
  const shortImport = importId.replace(/[^a-zA-Z0-9]/g, "").slice(0, 8).toUpperCase();
  return `IMP-${shortImport}-R${rowNumber}`;
}

export async function createImportRecord(
  client: Client,
  orgId: string,
  userId: string,
  importId: string,
  totalRows: number
): Promise<void> {
  await client.query(
    `INSERT INTO public.imports (org_id, id, user_id, status, total_rows)
     VALUES ($1, $2, $3, 'queued', $4)`,
    [orgId, importId, userId, totalRows]
  );
}

export interface ImportStatusResult {
  importId: string;
  status: string;
  totalRows: number;
  rowsDone: number;
  rowsFailed: number;
  finished: boolean;
  refusalReason: string | null;
  failures: Array<{ rowNumber: number; reason: string }>;
  truncatedFailures: number;
}

export async function getImportStatus(
  client: Client,
  orgId: string,
  userId: string,
  importId: string
): Promise<{ ok: true; status: ImportStatusResult } | { ok: false; error: string }> {
  const impRes = await client.query<{
    id: string;
    status: string;
    total_rows: number;
    rows_done: number;
    rows_failed: number;
    refusal_reason: string | null;
  }>(
    `SELECT id, status, total_rows, rows_done, rows_failed, refusal_reason
     FROM public.imports
     WHERE org_id = $1 AND id = $2 AND user_id = $3
     LIMIT 1`,
    [orgId, importId, userId]
  );

  const imp = impRes.rows[0];
  if (!imp) {
    return {
      ok: false,
      error: `Import "${importId}" was not found for your account.`,
    };
  }

  const failRes = await client.query<{
    row_number: number;
    error_reason: string | null;
  }>(
    `SELECT row_number, error_reason
     FROM public.import_rows
     WHERE org_id = $1 AND import_id = $2 AND status = 'failed'
     ORDER BY row_number ASC
     LIMIT 10`,
    [orgId, importId]
  );

  const finished =
    imp.status === "completed" ||
    imp.status === "completed_with_errors" ||
    imp.status === "refused";

  return {
    ok: true,
    status: {
      importId: imp.id,
      status: imp.status,
      totalRows: imp.total_rows,
      rowsDone: imp.rows_done,
      rowsFailed: imp.rows_failed,
      finished,
      refusalReason: imp.refusal_reason,
      failures: failRes.rows.map((r) => ({
        rowNumber: r.row_number,
        reason: r.error_reason ?? "Unknown error",
      })),
      truncatedFailures: Math.max(0, imp.rows_failed - failRes.rows.length),
    },
  };
}

async function resolveTenantRoutingForOrg(
  db: D1Database,
  orgId: string
): Promise<{ tier: TenantTier; dbBinding: TenantDbBinding }> {
  const row = await db
    .prepare(
      `SELECT COALESCE(tier, 'shared') AS tier, COALESCE(db_binding, 'DB') AS dbBinding
       FROM tenants WHERE org_id = ? LIMIT 1`
    )
    .bind(orgId)
    .first<{ tier: string; dbBinding: string }>();

  const tier: TenantTier = row?.tier === "dedicated" ? "dedicated" : "shared";
  const dbBinding: TenantDbBinding =
    tier === "dedicated" && row?.dbBinding === "DB_DEDICATED"
      ? "DB_DEDICATED"
      : "DB";

  return { tier, dbBinding };
}

async function recomputeImportTotals(
  client: Client,
  orgId: string,
  importId: string
): Promise<void> {
  await client.query(
    `UPDATE public.imports i
     SET
       rows_done = COALESCE((
         SELECT COUNT(*)::int FROM public.import_rows r
         WHERE r.org_id = i.org_id AND r.import_id = i.id AND r.status = 'succeeded'
       ), 0),
       rows_failed = COALESCE((
         SELECT COUNT(*)::int FROM public.import_rows r
         WHERE r.org_id = i.org_id AND r.import_id = i.id AND r.status = 'failed'
       ), 0),
       status = CASE
         WHEN i.status = 'refused' THEN 'refused'
         WHEN (
           SELECT COUNT(*)::int FROM public.import_rows r
           WHERE r.org_id = i.org_id AND r.import_id = i.id
         ) >= i.total_rows THEN
           CASE
             WHEN EXISTS (
               SELECT 1 FROM public.import_rows r
               WHERE r.org_id = i.org_id AND r.import_id = i.id AND r.status = 'failed'
             ) THEN 'completed_with_errors'
             ELSE 'completed'
           END
         ELSE 'processing'
       END,
       updated_at = NOW()
     WHERE i.org_id = $1 AND i.id = $2`,
    [orgId, importId]
  );
}

/**
 * Processes a single OrderImportMessage inside the tenant-scoped Postgres transaction.
 * Exported directly so unit tests can invoke it without needing a live Queue binding.
 */
export async function processImportMessage(
  env: Env,
  msg: OrderImportMessage
): Promise<{ status: "processed" | "refused" | "skipped" }> {
  const { orgId, userId } = msg.tenant;
  if (!orgId || !userId) {
    return { status: "refused" };
  }

  // Re-check live membership & role in D1 at run time (Step 12 requirement:
  // if a user was removed mid-import, refuse remaining batches instead of writing).
  const liveTenant: TenantContext | null = await resolveTenantContext(
    env.AUTH_DB,
    userId,
    orgId,
    msg.tenant.requestId
  );

  if (!liveTenant) {
    const routing = await resolveTenantRoutingForOrg(env.AUTH_DB, orgId);
    await forTenant(env, { orgId, ...routing }, async (client) => {
      await client.query(
        `UPDATE public.imports
         SET status = 'refused',
             refusal_reason = 'User is no longer a member of this company; remaining batches were refused.',
             updated_at = NOW()
         WHERE org_id = $1 AND id = $2`,
        [orgId, msg.importId]
      );
    });
    return { status: "refused" };
  }

  return forTenant(env, liveTenant, async (client) => {
    const impCheck = await client.query<{ status: string }>(
      `SELECT status FROM public.imports WHERE org_id = $1 AND id = $2 LIMIT 1`,
      [orgId, msg.importId]
    );
    if (impCheck.rows.length === 0) {
      return { status: "skipped" as const };
    }
    if (impCheck.rows[0].status === "refused") {
      return { status: "refused" as const };
    }

    for (const row of msg.rows) {
      const existingRow = await client.query<{ row_number: number }>(
        `SELECT row_number FROM public.import_rows
         WHERE org_id = $1 AND import_id = $2 AND row_number = $3 LIMIT 1`,
        [orgId, msg.importId, row.rowNumber]
      );
      if (existingRow.rows.length > 0) {
        continue;
      }

      const qty = Number(row.quantityRaw);
      const parsed = CreateOrderInputSchema.safeParse({
        customerId: row.customerId,
        ...(row.orderDate ? { orderDate: row.orderDate } : {}),
        ...(row.notes ? { notes: row.notes } : {}),
        items: [{ productId: row.productId, quantity: qty }],
      });

      if (!parsed.success) {
        const reason = parsed.error.issues
          .map((i) => `${i.path.join(".") || "row"}: ${i.message}`)
          .join("; ");
        await client.query(
          `INSERT INTO public.import_rows (org_id, import_id, row_number, status, error_reason)
           VALUES ($1, $2, $3, 'failed', $4)
           ON CONFLICT (org_id, import_id, row_number) DO NOTHING`,
          [orgId, msg.importId, row.rowNumber, reason.slice(0, 400)]
        );
        continue;
      }

      const orderId = importOrderId(msg.importId, row.rowNumber);
      await client.query("SAVEPOINT sp_import_row");
      try {
        const created = await createOrder(client, orgId, parsed.data, {
          orderId,
        });
        await client.query("RELEASE SAVEPOINT sp_import_row");

        if (!created.ok) {
          await client.query(
            `INSERT INTO public.import_rows (org_id, import_id, row_number, status, error_reason)
             VALUES ($1, $2, $3, 'failed', $4)
             ON CONFLICT (org_id, import_id, row_number) DO NOTHING`,
            [orgId, msg.importId, row.rowNumber, created.error.slice(0, 400)]
          );
        } else {
          await client.query(
            `INSERT INTO public.import_rows (org_id, import_id, row_number, status, order_id)
             VALUES ($1, $2, $3, 'succeeded', $4)
             ON CONFLICT (org_id, import_id, row_number) DO NOTHING`,
            [orgId, msg.importId, row.rowNumber, created.order.orderId]
          );
        }
      } catch (err) {
        await client.query("ROLLBACK TO SAVEPOINT sp_import_row");
        const msgText =
          err instanceof Error ? err.message : "Database error inserting row.";
        await client.query(
          `INSERT INTO public.import_rows (org_id, import_id, row_number, status, error_reason)
           VALUES ($1, $2, $3, 'failed', $4)
           ON CONFLICT (org_id, import_id, row_number) DO NOTHING`,
          [orgId, msg.importId, row.rowNumber, msgText.slice(0, 400)]
        );
      }
    }

    await recomputeImportTotals(client, orgId, msg.importId);
    return { status: "processed" as const };
  });
}

/**
 * Dead-letter queue handler: marks any unprocessed rows in a dead-lettered
 * message as failed so the import finishes instead of hanging forever.
 */
export async function processDeadLetterMessage(
  env: Env,
  msg: OrderImportMessage
): Promise<void> {
  const { orgId } = msg.tenant;
  if (!orgId) return;

  const routing = await resolveTenantRoutingForOrg(env.AUTH_DB, orgId);
  await forTenant(env, { orgId, ...routing }, async (client) => {
    for (const row of msg.rows) {
      await client.query(
        `INSERT INTO public.import_rows (org_id, import_id, row_number, status, error_reason)
         VALUES ($1, $2, $3, 'failed', $4)
         ON CONFLICT (org_id, import_id, row_number) DO NOTHING`,
        [
          orgId,
          msg.importId,
          row.rowNumber,
          "Moved to dead-letter queue after exhausting queue retries.",
        ]
      );
    }
    await recomputeImportTotals(client, orgId, msg.importId);
  });
}

export async function handleOrderImportQueue(
  batch: MessageBatch<OrderImportMessage>,
  env: Env
): Promise<void> {
  const isDlq = batch.queue === IMPORT_DLQ_NAME;

  for (const message of batch.messages) {
    try {
      if (isDlq) {
        await processDeadLetterMessage(env, message.body);
        message.ack();
      } else {
        await processImportMessage(env, message.body);
        message.ack();
      }
    } catch (err) {
      console.error(
        `Queue ${batch.queue} message ${message.id} failed:`,
        err instanceof Error ? err.message : String(err)
      );
      if (isDlq) {
        message.ack();
      } else {
        message.retry();
      }
    }
  }
}
