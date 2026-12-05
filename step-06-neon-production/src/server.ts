import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
  type AuthenticatedIdentity,
  listCompanyMembersFromDb,
} from "./auth";
import { forTenant } from "./db";
import {
  CreateOrderInputSchema,
  GetSalesSummaryInputSchema,
  ListOrdersInputSchema,
  createOrder,
  getSalesSummary,
  listOrders,
} from "./order-queries";
import {
  BusinessQuestionSchema,
  DesignComparisonSchema,
  describeSchemaFromDb,
  runBusinessQuestion,
  runDesignComparison,
} from "./sales-queries";

const companyMemberSchema = z.object({
  userId: z.string(),
  name: z.string(),
  email: z.string(),
  role: z.enum(["admin", "member"]),
});

const listCompanyMembersOutputSchema = z.object({
  orgId: z.string(),
  members: z.array(companyMemberSchema),
  count: z.number().int().nonnegative(),
});

/**
 * Builds a fresh stateless McpServer scoped strictly to the verified caller's
 * company (orgId), userId, and live D1 role. Every Postgres call runs inside
 * forTenant(env, identity.orgId, ...) through Hyperdrive with forced RLS.
 */
export function createServer(
  env: Env,
  identity: AuthenticatedIdentity
): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-06",
    version: "0.1.0",
  });

  server.registerTool(
    "list_orders",
    {
      title: "List Sales Orders",
      description:
        "List Stockroom sales orders for the signed-in company with optional date, customer, product, and status filters plus cursor pagination. Returns compact order summaries to fit the model's context.",
      inputSchema: ListOrdersInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      try {
        const result = await forTenant(env, identity.orgId, (client) =>
          listOrders(client, identity.orgId, args)
        );

        if (!result.ok) {
          return {
            isError: true,
            content: [{ type: "text", text: result.error }],
          };
        }

        const text =
          result.count === 0
            ? "No orders matched your filters."
            : [
                `Showing ${result.count} order(s):`,
                ...result.orders.map(
                  (o) =>
                    `- ${o.orderId} | ${o.orderDate} | ${o.customerName} (${o.customerId}) | ${o.status} | ${o.lineCount} item(s) | PKR ${o.totalPkr.toLocaleString("en-US")}`
                ),
                ...(result.nextCursor
                  ? [`More orders available — pass cursor "${result.nextCursor}" to list_orders.`]
                  : ["End of results."]),
              ].join("\n");

        return {
          content: [{ type: "text", text }],
          structuredContent: {
            orders: result.orders,
            count: result.count,
            nextCursor: result.nextCursor,
          },
        };
      } catch {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "Could not list orders right now. Please try again.",
            },
          ],
        };
      }
    }
  );

  server.registerTool(
    "get_sales_summary",
    {
      title: "Get Sales Summary",
      description:
        "Return compact non-cancelled sales totals grouped by 'month', 'product', or 'customer' for the signed-in company, with optional dateFrom and dateTo filters.",
      inputSchema: GetSalesSummaryInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      try {
        const summary = await forTenant(env, identity.orgId, (client) =>
          getSalesSummary(client, identity.orgId, args)
        );

        const text =
          summary.rowCount === 0
            ? `No sales found for groupBy="${summary.groupBy}" in the selected range.`
            : [
                `Sales summary by ${summary.groupBy} (${summary.rowCount} row(s)):`,
                JSON.stringify(summary.rows, null, 2),
              ].join("\n");

        return {
          content: [{ type: "text", text }],
          structuredContent: summary,
        };
      } catch {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "Could not compute sales summary right now. Please try again.",
            },
          ],
        };
      }
    }
  );

  server.registerTool(
    "create_order",
    {
      title: "Create Sales Order",
      description:
        "Create a new sales order and its line items atomically in one Postgres transaction for the signed-in company. Snapshots each product's current catalog price into order_items.unit_price_pkr.",
      inputSchema: CreateOrderInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (args) => {
      try {
        const result = await forTenant(env, identity.orgId, (client) =>
          createOrder(client, identity.orgId, args)
        );

        if (!result.ok) {
          return {
            isError: true,
            content: [{ type: "text", text: result.error }],
          };
        }

        const { order } = result;
        const text = [
          `Created order ${order.orderId} for ${order.customerName} (${order.customerId}) on ${order.orderDate} [${order.status}].`,
          ...order.items.map(
            (i) =>
              `- Line ${i.lineNumber}: ${i.quantity} x ${i.productName} (${i.productId}) @ PKR ${i.unitPricePkr.toLocaleString("en-US")} = PKR ${i.lineTotalPkr.toLocaleString("en-US")}`
          ),
          `Order Total: PKR ${order.totalPkr.toLocaleString("en-US")}`,
        ].join("\n");

        return {
          content: [{ type: "text", text }],
          structuredContent: { order },
        };
      } catch {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "Order creation failed and was rolled back cleanly. Verify the customerId and productIds and try again.",
            },
          ],
        };
      }
    }
  );

  server.registerTool(
    "describe_schema",
    {
      title: "Describe Sales Database Schema",
      description:
        "Inspect Stockroom's normalized 3NF Postgres sales schema (tables, columns, primary keys, and foreign keys) without returning sample rows.",
      inputSchema: z.object({}),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      try {
        const schema = await forTenant(env, identity.orgId, (client) =>
          describeSchemaFromDb(client)
        );

        const summary = [
          "Stockroom 3NF Sales Schema (Neon Postgres + Hyperdrive + Forced RLS):",
          ...schema.tables.map(
            (t) =>
              `- public.${t.table} | PK: (${t.primaryKey.join(", ")}) | FKs: ${
                t.foreignKeys.length > 0 ? t.foreignKeys.join("; ") : "none"
              } | Columns: ${t.columns.map((c) => `${c.name}:${c.type}`).join(", ")}`
          ),
        ].join("\n");

        return {
          content: [{ type: "text", text: summary }],
          structuredContent: schema,
        };
      } catch {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "Could not read schema right now. Please try again.",
            },
          ],
        };
      }
    }
  );

  server.registerTool(
    "answer_business_question",
    {
      title: "Answer Sales Business Question",
      description:
        "Run one of ten pre-reviewed, parameterized sales queries against Neon Postgres for the signed-in company. Never accepts arbitrary SQL.",
      inputSchema: z.object({
        question: BusinessQuestionSchema,
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ question }) => {
      try {
        const result = await forTenant(env, identity.orgId, (client) =>
          runBusinessQuestion(client, identity.orgId, question)
        );

        const text =
          result.rowCount === 0
            ? `${result.title}: no sales rows found for your company.`
            : [
                `${result.title} (${result.rowCount} row(s)):`,
                result.description,
                JSON.stringify(result.rows, null, 2),
              ].join("\n");

        return {
          content: [{ type: "text", text }],
          structuredContent: result,
        };
      } catch {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Could not answer "${question}" right now. Please try again.`,
            },
          ],
        };
      }
    }
  );

  server.registerTool(
    "compare_designs",
    {
      title: "Compare Flat Spreadsheet vs 3NF Schema",
      description:
        "Compare staging.flat_sales against the normalized 3NF tables for the signed-in company to demonstrate update anomalies and 1NF/3NF fixes.",
      inputSchema: z.object({
        comparison: DesignComparisonSchema,
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ comparison }) => {
      try {
        const result = await forTenant(env, identity.orgId, (client) =>
          runDesignComparison(client, identity.orgId, comparison)
        );

        const text = [
          `Comparison: ${result.comparison} — ${result.anomalyType}`,
          result.explanation,
          "",
          `Flat spreadsheet: ${JSON.stringify(result.flatResult)}`,
          `Normalized 3NF: ${JSON.stringify(result.normalizedResult)}`,
        ].join("\n");

        return {
          content: [{ type: "text", text }],
          structuredContent: result,
        };
      } catch {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Could not run comparison "${comparison}" right now.`,
            },
          ],
        };
      }
    }
  );

  server.registerTool(
    "list_company_members",
    {
      title: "List Company Members (Admin Only)",
      description:
        "List all members and their roles in your signed-in company. Admin role required; non-admin members receive a 403 forbidden error.",
      inputSchema: z.object({}),
      outputSchema: listCompanyMembersOutputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      if (identity.role !== "admin") {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "Forbidden (403): list_company_members requires the admin role in your company. Your current role is member.",
            },
          ],
        };
      }

      const members = await listCompanyMembersFromDb(
        env.AUTH_DB,
        identity.orgId
      );

      const structured = {
        orgId: identity.orgId,
        members,
        count: members.length,
      };

      const summary = [
        `Company ${identity.orgId} has ${members.length} member(s):`,
        ...members.map((m) => `- ${m.name} <${m.email}> (${m.role})`),
      ].join("\n");

      return {
        content: [{ type: "text", text: summary }],
        structuredContent: structured,
      };
    }
  );

  return server;
}
