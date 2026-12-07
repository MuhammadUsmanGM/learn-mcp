import { RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { listCompanyMembersFromDb } from "./auth";
import {
  UpdateCompanySettingsInputSchema,
  getCompanySettings,
  updateCompanySettings,
} from "./company-settings";
import {
  BulkImportOrdersInputSchema,
  GetImportStatusInputSchema,
  IMPORT_BATCH_SIZE,
  type OrderImportMessage,
  chunkRows,
  createImportRecord,
  getImportStatus,
  parseImportCsv,
} from "./imports";
import { listAuditLogs, recordAuditLog } from "./audit";
import {
  mintSealedConfirmation,
  verifySealedConfirmation,
} from "./confirmation";
import {
  MCP_SCOPES,
  checkToolAuthorization,
  frameUntrustedText,
  redactSecrets,
} from "./security";
import {
  ListRecentEventsInputSchema,
  type OutboxQueueMessage,
  SubscribeEventsInputSchema,
  UnsubscribeEventsInputSchema,
  listRecentEvents,
  publishOutboxEventsToQueue,
  validateWebhookUrl,
  writeOrderOutboxEvents,
} from "./events";
import {
  AddToDraftInputSchema,
  lookupDraftEntry,
  submitDraftOrder,
} from "./draft";
import {
  ApproveReportInputSchema,
  GenerateSalesReportTaskInputSchema,
  GetReportStatusInputSchema,
  StartSalesReportInputSchema,
  approveReport,
  getReportStatus,
  startSalesReport,
} from "./reports";
import {
  TASK_POLL_INTERVAL_MS,
  TASK_TTL_MS,
  registerMcpTasksHandlers,
} from "./tasks";
import { forTenant } from "./db";
import {
  CreateOrderInputSchema,
  GetSalesSummaryInputSchema,
  ListOrdersInputSchema,
  createOrder,
  getOrderFormCatalog,
  getSalesSummary,
  listOrders,
} from "./order-queries";
import {
  UpgradePlanInputSchema,
  consumeCompanyQuota,
  createCheckoutSessionForOrg,
  getCompanyUsageSnapshot,
  isChatGptDirectoryListing,
} from "./billing";
import {
  KPI_CARD_HTML,
  ORDERS_TABLE_HTML,
  ORDER_FORM_HTML,
  PLAN_CARD_HTML,
  SALES_CHART_HTML,
  TASK_STATUS_HTML,
  WIDGET_URIS,
} from "./widgets/generated";
import { GetSalesKpisInputSchema, getSalesKpis } from "./sales-queries";
import {
  UpdateCompanyPlaybookInputSchema,
  updateCompanyPlaybook,
} from "./playbook";
import {
  AddPolicyDocumentInputSchema,
  FindProductsInputSchema,
  SearchSalesPolicyInputSchema,
  addPolicyDocument,
  findProducts,
  searchSalesPolicy,
} from "./retrieval";
import { createTenantSkillsExtension } from "./skills";
import { enforceWriteLimit, getUserState } from "./user-state-client";
import {
  BusinessQuestionSchema,
  DesignComparisonSchema,
  describeSchemaFromDb,
  runBusinessQuestion,
  runDesignComparison,
} from "./sales-queries";
import {
  type TenantContext,
  createCompanyInvitation,
  createTenantEnvelope,
  listUserCompanies,
  removeCompanyMember,
} from "./tenant";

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
 * TenantContext ({ orgId, userId, role, tier, dbBinding, email, requestId }).
 * No tool accepts org_id, user_id, or arbitrary SQL, and no tool switches companies.
 * Tool code never inspects which database tier it runs on.
 */
export function createServer(
  env: Env,
  ctx: TenantContext,
  baseURL: string
): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-20",
    version: "0.1.0",
  });

  // Attach tenant-scoped Skills over MCP extension (io.modelcontextprotocol/skills)
  // Serves shared `monthly-sales-review` + per-company `company-playbook` under cacheScope: "private".
  createTenantSkillsExtension(env, ctx).attach(server);

  // Attach standard MCP Tasks extension (tasks/get, tasks/result, tasks/list, tasks/cancel, tasks/update)
  registerMcpTasksHandlers(server, env, ctx);

  const strictCspMeta = {
    ui: {
      csp: {
        connectDomains: [] as string[],
        resourceDomains: [] as string[],
      },
    },
  };

  server.registerResource(
    "Stockroom Plan & Usage",
    WIDGET_URIS.PLAN_CARD,
    {
      description:
        "Interactive React card showing the company's current Stockroom plan, monthly tool call usage, and report quota.",
      mimeType: RESOURCE_MIME_TYPE,
      _meta: strictCspMeta,
    },
    async () => ({
      contents: [
        {
          uri: WIDGET_URIS.PLAN_CARD,
          mimeType: RESOURCE_MIME_TYPE,
          text: PLAN_CARD_HTML,
          _meta: strictCspMeta,
        },
      ],
    })
  );

  server.registerResource(
    "Stockroom Sales & Operations KPI Card",
    WIDGET_URIS.KPI_CARD,
    {
      description:
        "Interactive React KPI summary card widget showing revenue, order count, average order value, fulfillment rate, next-quarter forecast, top customer/product, pending imports, and draft status.",
      mimeType: RESOURCE_MIME_TYPE,
      _meta: strictCspMeta,
    },
    async () => ({
      contents: [
        {
          uri: WIDGET_URIS.KPI_CARD,
          mimeType: RESOURCE_MIME_TYPE,
          text: KPI_CARD_HTML,
          _meta: strictCspMeta,
        },
      ],
    })
  );

  server.registerResource(
    "Stockroom Orders Table",
    WIDGET_URIS.ORDERS_TABLE,
    {
      description:
        "Interactive React orders table widget for browsing, filtering, sorting, and paginating Stockroom sales orders.",
      mimeType: RESOURCE_MIME_TYPE,
      _meta: strictCspMeta,
    },
    async () => ({
      contents: [
        {
          uri: WIDGET_URIS.ORDERS_TABLE,
          mimeType: RESOURCE_MIME_TYPE,
          text: ORDERS_TABLE_HTML,
          _meta: strictCspMeta,
        },
      ],
    })
  );

  server.registerResource(
    "Stockroom Sales Chart",
    WIDGET_URIS.SALES_CHART,
    {
      description:
        "Interactive React sales revenue bar chart widget with month, product, and customer breakdown switcher.",
      mimeType: RESOURCE_MIME_TYPE,
      _meta: strictCspMeta,
    },
    async () => ({
      contents: [
        {
          uri: WIDGET_URIS.SALES_CHART,
          mimeType: RESOURCE_MIME_TYPE,
          text: SALES_CHART_HTML,
          _meta: strictCspMeta,
        },
      ],
    })
  );

  server.registerResource(
    "Stockroom Sales Report Task Status",
    WIDGET_URIS.TASK_STATUS,
    {
      description:
        "Interactive React TaskStatus widget showing live Workflow progress and finished sales report totals.",
      mimeType: RESOURCE_MIME_TYPE,
      _meta: strictCspMeta,
    },
    async () => ({
      contents: [
        {
          uri: WIDGET_URIS.TASK_STATUS,
          mimeType: RESOURCE_MIME_TYPE,
          text: TASK_STATUS_HTML,
          _meta: strictCspMeta,
        },
      ],
    })
  );

  server.registerResource(
    "Stockroom Order Entry Form",
    WIDGET_URIS.ORDER_FORM,
    {
      description:
        "Interactive React order-entry form widget that lets users select a customer and products and submit directly to create_order.",
      mimeType: RESOURCE_MIME_TYPE,
      _meta: strictCspMeta,
    },
    async () => ({
      contents: [
        {
          uri: WIDGET_URIS.ORDER_FORM,
          mimeType: RESOURCE_MIME_TYPE,
          text: ORDER_FORM_HTML,
          _meta: strictCspMeta,
        },
      ],
    })
  );

  async function checkPlanQuota(cost = 1, isReport = false) {
    const quota = await consumeCompanyQuota(env, ctx, cost, isReport);
    if (quota.allowed) return null;

    const directoryMode = isChatGptDirectoryListing(env);
    const upgradeHint = directoryMode
      ? "Contact your company administrator to review plan limits."
      : `Upgrade your plan via upgrade_plan or visit ${baseURL}/billing/test-checkout.`;

    return {
      isError: true as const,
      structuredContent: {
        error: quota.reason ?? "LIMIT_REACHED",
        planId: quota.snapshot.planId,
        usedCalls: quota.snapshot.usedCalls,
        limitCalls: quota.snapshot.limitCalls,
      },
      content: [
        {
          type: "text" as const,
          text:
            quota.reason === "PLAN_CANCELED"
              ? `PLAN_CANCELED: Your company's subscription is canceled. ${upgradeHint}`
              : `PLAN_LIMIT_REACHED: Monthly limit reached (${quota.snapshot.usedCalls}/${quota.snapshot.limitCalls} calls on ${quota.snapshot.planName}). ${upgradeHint}`,
        },
      ],
    };
  }

  server.registerTool(
    "get_my_plan",
    {
      title: "Get My Plan & Usage",
      description:
        "Show the signed-in company's active Stockroom plan (Free, Pro, or Team), monthly tool-call usage, and report quota.",
      inputSchema: z.object({}),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: {
        ui: {
          resourceUri: WIDGET_URIS.PLAN_CARD,
        },
      },
    },
    async () => {
      const snap = await getCompanyUsageSnapshot(env, ctx);
      const directoryMode = isChatGptDirectoryListing(env);
      const payload = {
        ...snap,
        upgradeNote: directoryMode
          ? null
          : "To upgrade, ask 'upgrade my plan to pro' (opens Stripe Checkout outside the chat).",
      };
      return {
        structuredContent: payload as unknown as Record<string, unknown>,
        content: [
          {
            type: "text",
            text: `Plan: ${snap.planName} (${snap.status}) · Usage: ${snap.usedCalls}/${snap.limitCalls} tool calls this month (${snap.remainingCalls} remaining), ${snap.usedReports}/${snap.limitReports} reports.`,
          },
        ],
      };
    }
  );

  server.registerTool(
    "upgrade_plan",
    {
      title: "Upgrade Company Plan",
      description:
        "Create a Stripe Checkout session (test mode) to upgrade the signed-in company to Pro or Team. Owner or admin role required. Opens Stripe Checkout outside the chat via URL-mode elicitation.",
      inputSchema: UpgradePlanInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async (args) => {
      if (isChatGptDirectoryListing(env)) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "UPGRADE_UNAVAILABLE: In-chat upgrades are disabled in directory listing mode.",
            },
          ],
        };
      }

      const session = await createCheckoutSessionForOrg(
        env,
        ctx,
        args.planId,
        baseURL
      );
      if (!session.ok) {
        return {
          isError: true,
          content: [{ type: "text", text: session.error }],
        };
      }

      const sealed = await mintSealedConfirmation(
        env,
        ctx,
        "upgrade_plan",
        {
          planId: args.planId,
          sessionId: session.sessionId,
        },
        "UPGRADE"
      );

      return {
        structuredContent: {
          status: "input_required",
          mode: "url",
          elicitation: {
            mode: "url",
            url: session.checkoutUrl,
            message: `Complete your ${args.planId.toUpperCase()} plan upgrade on Stripe Checkout outside the chat.`,
            elicitationId: session.sessionId,
          },
          requestState: sealed.confirmationToken,
          checkoutUrl: session.checkoutUrl,
        },
        content: [
          {
            type: "text",
            text: `Open Stripe Checkout outside the chat to upgrade to ${args.planId.toUpperCase()}: ${session.checkoutUrl} (session ${session.sessionId}). Your plan updates once Stripe's webhook confirms payment.`,
          },
        ],
      };
    }
  );

  server.registerTool(
    "get_sales_kpis",
    {
      title: "Get Sales & Operations KPIs",
      description:
        "Show a compact executive KPI Card widget with total revenue, order count, average order value, fulfillment rate, next-quarter run-rate forecast, top customer/product, pending imports, and current draft order status for the signed-in company. Use this for executive questions like 'how did we do last quarter?', 'show our sales forecast', or 'pending imports and my draft order'.",
      inputSchema: GetSalesKpisInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: {
        ui: {
          resourceUri: WIDGET_URIS.KPI_CARD,
        },
      },
    },
    async (args) => {
      try {
        const quotaErr = await checkPlanQuota(1, false);
        if (quotaErr) return quotaErr;

        const [kpis, draft] = await Promise.all([
          forTenant(env, ctx, (client) => getSalesKpis(client, ctx.orgId, args)),
          args.includeOperations !== false
            ? getUserState(env, ctx).getDraft().catch(() => null)
            : Promise.resolve(null),
        ]);

        const payload = {
          ...kpis,
          hasDraftOrder: Boolean(draft && draft.items.length > 0),
          draftItemCount: draft?.items.length ?? 0,
        };

        return {
          structuredContent: payload as unknown as Record<string, unknown>,
          content: [
            {
              type: "text",
              text: `${payload.periodLabel}: PKR ${payload.revenuePkr.toLocaleString("en-US")} across ${payload.orderCount} orders (avg PKR ${payload.avgOrderValuePkr.toLocaleString("en-US")}, ${payload.fulfillmentRatePct}% fulfilled, next-quarter forecast PKR ${payload.forecastNextQuarterPkr.toLocaleString("en-US")}, ${payload.pendingImports} pending imports, ${payload.draftItemCount} draft line(s)).`,
            },
          ],
        };
      } catch (err) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Failed to compute sales KPIs: ${redactSecrets(err instanceof Error ? err.message : String(err))}`,
            },
          ],
        };
      }
    }
  );

  server.registerTool(
    "list_orders",
    {
      title: "List Sales Orders",
      description:
        "Show an interactive Orders Table widget of Stockroom sales orders for the signed-in company, with optional date, customer, product, and status filters plus cursor pagination. Use this tool whenever the user asks to view, list, browse, or filter individual orders. Also returns a compact text summary for non-UI clients.",
      inputSchema: ListOrdersInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: {
        ui: {
          resourceUri: WIDGET_URIS.ORDERS_TABLE,
        },
      },
    },
    async (args) => {
      try {
        const quotaErr = await checkPlanQuota(1, false);
        if (quotaErr) return quotaErr;

        const result = await forTenant(env, ctx, (client) =>
          listOrders(client, ctx.orgId, args)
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
                  ? [
                      `More orders available — pass cursor "${result.nextCursor}" to list_orders.`,
                    ]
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
        "Show an interactive Sales Chart widget of non-cancelled revenue totals grouped by 'month', 'product', or 'customer' for the signed-in company, with optional dateFrom and dateTo filters. Use this tool whenever the user asks for a chart, trend, revenue breakdown, or top products/customers. Also returns a compact text summary for non-UI clients.",
      inputSchema: GetSalesSummaryInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: {
        ui: {
          resourceUri: WIDGET_URIS.SALES_CHART,
        },
      },
    },
    async (args) => {
      try {
        const quotaErr = await checkPlanQuota(1, false);
        if (quotaErr) return quotaErr;

        const summary = await forTenant(env, ctx, (client) =>
          getSalesSummary(client, ctx.orgId, args)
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
    "open_order_form",
    {
      title: "Open New Order Form",
      description:
        "Open an interactive Order Entry Form widget populated with the signed-in company's customers and active products so the user can pick items, quantities, and notes and submit a new order directly. Use this tool whenever the user wants to create, place, or enter a new order without giving exact customerId/productId codes.",
      inputSchema: z.object({
        defaultCustomerId: z
          .string()
          .optional()
          .describe("Optional customer ID to pre-select in the order form."),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: {
        ui: {
          resourceUri: WIDGET_URIS.ORDER_FORM,
        },
      },
    },
    async ({ defaultCustomerId }) => {
      try {
        const catalog = await forTenant(env, ctx, (client) =>
          getOrderFormCatalog(client, ctx.orgId)
        );
        const text = [
          `Order form ready for your company (${catalog.customers.length} customer(s), ${catalog.products.length} active product(s)).`,
          "Customers: " +
            catalog.customers.map((c) => `${c.name} (${c.id})`).join(", "),
          "Products: " +
            catalog.products
              .map(
                (p) =>
                  `${p.name} (${p.sku}, PKR ${p.catalogPricePkr.toLocaleString("en-US")})`
              )
              .join(", "),
        ].join("\n");

        return {
          content: [{ type: "text", text }],
          structuredContent: {
            customers: catalog.customers,
            products: catalog.products,
            ...(defaultCustomerId ? { defaultCustomerId } : {}),
          },
        };
      } catch (err) {
        console.error("open_order_form error:", err);
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "Could not load the order form catalog right now. Please try again.",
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
      const limited = await enforceWriteLimit(env, ctx, "create_order");
      if (limited) return limited;
      try {
        const envelope = createTenantEnvelope(ctx);
        const result = await forTenant(env, ctx, async (client) => {
          const created = await createOrder(client, ctx.orgId, args);
          if (!created.ok) {
            return { created, outbox: [] as OutboxQueueMessage[] };
          }
          const outbox = await writeOrderOutboxEvents(
            client,
            ctx.orgId,
            envelope,
            {
              orderId: created.order.orderId,
              orderDate: created.order.orderDate,
              totalPkr: created.order.totalPkr,
              customerName: created.order.customerName,
            }
          );
          return { created, outbox };
        });

        if (!result.created.ok) {
          return {
            isError: true,
            content: [{ type: "text", text: result.created.error }],
          };
        }

        await publishOutboxEventsToQueue(env, result.outbox);

        const { order } = result.created;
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
        const schema = await forTenant(env, ctx, (client) =>
          describeSchemaFromDb(client)
        );

        const summary = [
          "Stockroom 3NF Sales Schema (Multi-Tenant Neon Postgres + Hyperdrive + Forced RLS):",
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
        const result = await forTenant(env, ctx, (client) =>
          runBusinessQuestion(client, ctx.orgId, question)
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
        const result = await forTenant(env, ctx, (client) =>
          runDesignComparison(client, ctx.orgId, comparison)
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
    "list_my_companies",
    {
      title: "List My Companies",
      description:
        "List every company you belong to, your role, isolation tier, and which company this token is bound to. To work in a different company, disconnect and reconnect the MCP connector and pick that company during authorization.",
      inputSchema: z.object({}),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      const companies = await listUserCompanies(env.AUTH_DB, ctx.userId);
      const lines = [
        `Active company for this token: ${ctx.orgId} (role: ${ctx.role}, tier: ${ctx.tier})`,
        `You belong to ${companies.length} company/companies:`,
        ...companies.map(
          (c) =>
            `- ${c.name} (${c.orgId}) | role: ${c.role} | tier: ${c.tier}${
              c.orgId === ctx.orgId ? " [ACTIVE]" : ""
            }`
        ),
        "",
        "Note: A token speaks for one company for its whole life. To work in another company, reconnect this MCP server and choose that company on the consent screen.",
      ];

      return {
        content: [{ type: "text", text: lines.join("\n") }],
        structuredContent: {
          activeOrgId: ctx.orgId,
          activeRole: ctx.role,
          activeTier: ctx.tier,
          companies,
        },
      };
    }
  );

  server.registerTool(
    "get_company_settings",
    {
      title: "Get Company Settings",
      description:
        "Read the signed-in company's display currency, fiscal year start month, and sales approval threshold. Cached per company in Workers KV under org:<orgId>:settings.",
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
        const { settings, source } = await getCompanySettings(env, ctx);
        const text = [
          `Company settings for ${settings.orgId} (source: ${source}):`,
          `- Currency: ${settings.currency}`,
          `- Fiscal year start month: ${settings.fiscalYearStartMonth}`,
          `- Sales threshold (PKR): ${settings.salesThresholdPkr.toLocaleString("en-US")}`,
          `- Updated at: ${settings.updatedAt}`,
        ].join("\n");

        return {
          content: [{ type: "text", text }],
          structuredContent: { settings, source },
        };
      } catch {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "Could not load company settings right now. Please try again.",
            },
          ],
        };
      }
    }
  );

  server.registerTool(
    "update_company_settings",
    {
      title: "Update Company Settings (Admin Only)",
      description:
        "Update the signed-in company's currency, fiscal year start month, or sales threshold. Admin role required; invalidates the company's KV cache entry on write.",
      inputSchema: UpdateCompanySettingsInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      const limited = await enforceWriteLimit(env, ctx, "update_company_settings");
      if (limited) return limited;
      if (ctx.role !== "admin") {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "Forbidden (403): update_company_settings requires the admin role in your company. Your current role is member.",
            },
          ],
        };
      }

      if (
        args.currency === undefined &&
        args.fiscalYearStartMonth === undefined &&
        args.salesThresholdPkr === undefined
      ) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "Provide at least one setting to update: currency, fiscalYearStartMonth, or salesThresholdPkr.",
            },
          ],
        };
      }

      try {
        const updated = await updateCompanySettings(env, ctx, args);
        const text = [
          `Updated company settings for ${updated.orgId}:`,
          `- Currency: ${updated.currency}`,
          `- Fiscal year start month: ${updated.fiscalYearStartMonth}`,
          `- Sales threshold (PKR): ${updated.salesThresholdPkr.toLocaleString("en-US")}`,
        ].join("\n");

        return {
          content: [{ type: "text", text }],
          structuredContent: { settings: updated },
        };
      } catch {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "Could not update company settings right now. Please try again.",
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
      if (ctx.role !== "admin") {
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

      const members = await listCompanyMembersFromDb(env.AUTH_DB, ctx.orgId);

      const structured = {
        orgId: ctx.orgId,
        members,
        count: members.length,
      };

      const summary = [
        `Company ${ctx.orgId} has ${members.length} member(s):`,
        ...members.map((m) => `- ${m.name} <${m.email}> (${m.role})`),
      ].join("\n");

      return {
        content: [{ type: "text", text: summary }],
        structuredContent: structured,
      };
    }
  );

  server.registerTool(
    "invite_member",
    {
      title: "Invite Company Member (Admin Only)",
      description:
        "Create a 7-day invitation for a colleague to join the signed-in company as a member or admin. Admin role required. Returns an accept URL the invitee opens while signed in with the invited email.",
      inputSchema: z.object({
        email: z
          .string()
          .email()
          .describe("Work email address of the person to invite."),
        role: z
          .enum(["admin", "member"])
          .default("member")
          .describe("Role to assign when the invitee accepts ('member' or 'admin')."),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ email, role }) => {
      const limited = await enforceWriteLimit(env, ctx, "invite_member");
      if (limited) return limited;
      if (ctx.role !== "admin") {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "Forbidden (403): invite_member requires the admin role in your company. Your current role is member.",
            },
          ],
        };
      }

      const invitation = await createCompanyInvitation(
        env.AUTH_DB,
        ctx,
        email,
        role
      );
      const acceptUrl = `${baseURL}/accept-invite?id=${encodeURIComponent(invitation.invitationId)}`;

      return {
        content: [
          {
            type: "text",
            text: [
              `Created invitation ${invitation.invitationId} for ${invitation.email} (${invitation.role}).`,
              `Share this link (expires ${invitation.expiresAt}): ${acceptUrl}`,
              "The invitee must sign in with that exact email address to accept.",
            ].join("\n"),
          },
        ],
        structuredContent: {
          ...invitation,
          acceptUrl,
        },
      };
    }
  );

  server.registerTool(
    "remove_member",
    {
      title: "Remove Company Member (Admin Only)",
      description:
        "Remove a member from the signed-in company by email. Admin role required; takes effect immediately on the removed member's next MCP request. Cannot remove the last admin.",
      inputSchema: z.object({
        email: z
          .string()
          .email()
          .describe("Email address of the member to remove from this company."),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ email }) => {
      const limited = await enforceWriteLimit(env, ctx, "remove_member");
      if (limited) return limited;
      if (ctx.role !== "admin") {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "Forbidden (403): remove_member requires the admin role in your company. Your current role is member.",
            },
          ],
        };
      }

      const result = await removeCompanyMember(env.AUTH_DB, ctx, email);
      if (!result.ok) {
        return {
          isError: true,
          content: [{ type: "text", text: result.error }],
        };
      }

      return {
        content: [
          {
            type: "text",
            text: `Removed ${result.removedEmail} from company ${ctx.orgId}. Their existing tokens for this company will be rejected on the next call.`,
          },
        ],
        structuredContent: {
          orgId: ctx.orgId,
          removedEmail: result.removedEmail,
        },
      };
    }
  );

  server.registerTool(
    "search_sales_policy",
    {
      title: "Search Sales Policy",
      description:
        "Search the signed-in company's sales policy documents (discounts, returns, credit terms, etc.) by meaning using pgvector. Always cite the exact documentId and line number for every rule you use. When abstained is true, tell the user plainly that the company's policies do not cover the question and never guess or invent a rule.",
      inputSchema: SearchSalesPolicyInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      try {
        const quotaErr = await checkPlanQuota(1, false);
        if (quotaErr) return quotaErr;

        const result = await forTenant(env, ctx, (client) =>
          searchSalesPolicy(client, env, ctx.orgId, args)
        );

        const text = result.abstained
          ? [
              `ABSTAINED (best similarity ${result.bestSimilarity} < threshold ${result.threshold}):`,
              result.message,
            ].join("\n")
          : [
              `Found ${result.passages.length} matching policy passage(s) (threshold ${result.threshold}):`,
              ...result.passages.map(
                (p) =>
                  `- [${p.documentId}, line ${p.line}] (${p.documentTitle} | similarity ${p.similarity}): ${p.content}`
              ),
              "",
              result.message,
            ].join("\n");

        return {
          content: [{ type: "text", text }],
          structuredContent: { ...result },
        };
      } catch (err) {
        console.error("search_sales_policy error:", err);
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "Could not search sales policies right now. Please try again.",
            },
          ],
        };
      }
    }
  );

  server.registerTool(
    "find_products",
    {
      title: "Find Products by Meaning or SKU",
      description:
        "Find products in the signed-in company's catalog by meaning from their descriptions (e.g. 'something for keeping vaccines cold') or by exact SKU code (e.g. 'SKU-RICE-25'). Cite the product SKU, name, price, and description in your answer.",
      inputSchema: FindProductsInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      try {
        const quotaErr = await checkPlanQuota(1, false);
        if (quotaErr) return quotaErr;

        const result = await forTenant(env, ctx, (client) =>
          findProducts(client, env, ctx.orgId, args)
        );

        const text = result.abstained
          ? result.message
          : [
              `Found ${result.products.length} matching product(s):`,
              ...result.products.map(
                (p) =>
                  `- ${p.sku} | ${p.name} (${p.category}) | PKR ${p.catalogPricePkr.toLocaleString("en-US")} | score ${p.similarity} [${p.matchType}]: ${p.description}`
              ),
              "",
              result.message,
            ].join("\n");

        return {
          content: [{ type: "text", text }],
          structuredContent: { ...result },
        };
      } catch (err) {
        console.error("find_products error:", err);
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "Could not search the product catalog right now. Please try again.",
            },
          ],
        };
      }
    }
  );

  server.registerTool(
    "add_policy_document",
    {
      title: "Add or Replace Policy Document (Admin Only)",
      description:
        "Admin only. Splits a company policy document into one passage per rule, embeds each passage with bge-m3 through Workers AI, and replaces any previous version of that documentId for the signed-in company in one transaction.",
      inputSchema: AddPolicyDocumentInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      const limited = await enforceWriteLimit(env, ctx, "add_policy_document");
      if (limited) return limited;
      if (ctx.role !== "admin") {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "Forbidden (403): add_policy_document requires the admin role in your company. Your current role is member.",
            },
          ],
        };
      }

      try {
        const result = await forTenant(env, ctx, (client) =>
          addPolicyDocument(client, env, ctx.orgId, args)
        );

        if (!result.ok) {
          return {
            isError: true,
            content: [{ type: "text", text: result.error }],
          };
        }

        const text = `Saved policy document "${result.documentId}" (${result.title}) for company ${ctx.orgId}: indexed ${result.passageCount} passage(s) at line(s) ${result.lines.join(", ")}.`;
        return {
          content: [{ type: "text", text }],
          structuredContent: { ...result },
        };
      } catch (err) {
        console.error("add_policy_document error:", err);
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "Could not save and embed the policy document right now. Please try again.",
            },
          ],
        };
      }
    }
  );

  server.registerTool(
    "update_company_playbook",
    {
      title: "Update Company Sales Playbook (Admin Only)",
      description:
        "Admin only. Updates the signed-in company's sales targets, product terms, or sign-off steps stored in Neon. Values are stored as plain data with strict length limits and rendered as quoted reference data in the per-company `company-playbook` skill (whose digest updates automatically so clients re-approve changes).",
      inputSchema: UpdateCompanyPlaybookInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      const limited = await enforceWriteLimit(env, ctx, "update_company_playbook");
      if (limited) return limited;
      if (ctx.role !== "admin") {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "Forbidden (403): update_company_playbook requires the admin role in your company. Your current role is member.",
            },
          ],
        };
      }

      if (
        args.salesTargets === undefined &&
        args.productTerms === undefined &&
        args.signOffSteps === undefined
      ) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "Provide at least one field to update: salesTargets, productTerms, or signOffSteps.",
            },
          ],
        };
      }

      try {
        const updated = await forTenant(env, ctx, (client) =>
          updateCompanyPlaybook(client, ctx.orgId, args)
        );

        const text = [
          `Updated company playbook for ${updated.orgId}:`,
          `- Sales targets: ${updated.salesTargets}`,
          `- Product terms: ${updated.productTerms}`,
          `- Sign-off steps: ${updated.signOffSteps}`,
          `The company-playbook skill digest has changed; clients will prompt for re-approval before loading the updated playbook.`,
        ].join("\n");

        return {
          content: [{ type: "text", text }],
          structuredContent: { playbook: updated },
        };
      } catch (err) {
        console.error("update_company_playbook error:", err);
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "Could not update company playbook right now. Please try again.",
            },
          ],
        };
      }
    }
  );

  server.registerTool(
    "add_to_draft",
    {
      title: "Add Item to Draft Order",
      description:
        "Add a product and quantity to the signed-in user's draft order, which is kept between messages until it is submitted, cleared, or untouched for 24 hours. Call it once per product; adding the same product again increases its quantity. Optionally set the customerId and notes on any call. The draft is private to the signed-in user. Counts as a write call (20 per minute per user).",
      inputSchema: AddToDraftInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (args) => {
      const limited = await enforceWriteLimit(env, ctx, "add_to_draft");
      if (limited) return limited;

      try {
        const lookup = await forTenant(env, ctx, (client) =>
          lookupDraftEntry(client, ctx.orgId, args.productId, args.customerId)
        );
        if (!lookup.ok) {
          return {
            isError: true,
            content: [{ type: "text", text: lookup.error }],
          };
        }

        const added = await getUserState(env, ctx).addItem(
          {
            productId: lookup.product.id,
            productName: lookup.product.name,
            unitPricePkr: lookup.product.price,
            quantity: args.quantity,
          },
          { customerId: args.customerId, notes: args.notes }
        );
        if (!added.ok) {
          return {
            isError: true,
            content: [{ type: "text", text: added.error }],
          };
        }

        const draft = added.draft;
        const total = draft.items.reduce(
          (sum, i) => sum + i.quantity * i.unitPricePkr,
          0
        );
        const text = [
          `Draft now has ${draft.items.length} product(s), customer: ${draft.customerId ?? "not set yet"}.`,
          ...draft.items.map(
            (i) =>
              `- ${i.quantity} x ${i.productName} (${i.productId}) @ PKR ${i.unitPricePkr.toLocaleString("en-US")}`
          ),
          `Estimated total: PKR ${total.toLocaleString("en-US")}`,
          "Add more items, view_draft to review, or submit_draft to place the order.",
        ].join("\n");

        return {
          content: [{ type: "text", text }],
          structuredContent: { draft, estimatedTotalPkr: total },
        };
      } catch (err) {
        console.error("add_to_draft error:", err);
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "Could not update the draft right now. Please try again.",
            },
          ],
        };
      }
    }
  );

  server.registerTool(
    "view_draft",
    {
      title: "View Draft Order",
      description:
        "Show the signed-in user's current draft order (customer, products, quantities, estimated total) before submitting. Read-only; returns an empty result when no draft exists.",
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
        const draft = await getUserState(env, ctx).getDraft();
        if (!draft) {
          return {
            content: [
              {
                type: "text",
                text: "There is no draft order. Use add_to_draft to start one.",
              },
            ],
            structuredContent: { draft: null, estimatedTotalPkr: 0 },
          };
        }

        const total = draft.items.reduce(
          (sum, i) => sum + i.quantity * i.unitPricePkr,
          0
        );
        const text = [
          `Draft ${draft.draftId.slice(0, 8)} | customer: ${draft.customerId ?? "not set yet"} | last changed ${new Date(draft.touchedAt).toISOString()}`,
          ...draft.items.map(
            (i) =>
              `- ${i.quantity} x ${i.productName} (${i.productId}) @ PKR ${i.unitPricePkr.toLocaleString("en-US")}`
          ),
          `Estimated total: PKR ${total.toLocaleString("en-US")}`,
          ...(draft.notes ? [`Notes: ${draft.notes}`] : []),
        ].join("\n");

        return {
          content: [{ type: "text", text }],
          structuredContent: { draft, estimatedTotalPkr: total },
        };
      } catch (err) {
        console.error("view_draft error:", err);
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "Could not read the draft right now. Please try again.",
            },
          ],
        };
      }
    }
  );

  server.registerTool(
    "clear_draft",
    {
      title: "Clear Draft Order",
      description:
        "Discard the signed-in user's draft order. Only the draft is removed; no saved order is touched. Counts as a write call (20 per minute per user).",
      inputSchema: z.object({}),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      const limited = await enforceWriteLimit(env, ctx, "clear_draft");
      if (limited) return limited;

      try {
        const { cleared } = await getUserState(env, ctx).clearDraft();
        return {
          content: [
            {
              type: "text",
              text: cleared
                ? "Draft cleared."
                : "There was no draft to clear.",
            },
          ],
          structuredContent: { cleared },
        };
      } catch (err) {
        console.error("clear_draft error:", err);
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "Could not clear the draft right now. Please try again.",
            },
          ],
        };
      }
    }
  );

  server.registerTool(
    "submit_draft",
    {
      title: "Submit Draft Order",
      description:
        "Validate the signed-in user's draft and save it as a real sales order in the company's database (same logic as create_order), then clear the draft. Safe to retry: submitting the same draft twice returns the already-saved order instead of creating a duplicate. The draft needs a customerId and at least one item. Counts as a write call (20 per minute per user).",
      inputSchema: z.object({}),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      const limited = await enforceWriteLimit(env, ctx, "submit_draft");
      if (limited) return limited;

      try {
        const state = getUserState(env, ctx);
        const draft = await state.getDraft();
        if (!draft) {
          return {
            isError: true,
            content: [
              {
                type: "text",
                text: "There is no draft to submit. Use add_to_draft first.",
              },
            ],
          };
        }

        const result = await forTenant(env, ctx, (client) =>
          submitDraftOrder(client, ctx.orgId, draft)
        );
        if (!result.ok) {
          return {
            isError: true,
            content: [{ type: "text", text: result.error }],
          };
        }

        // Clear the draft only after the order is saved. If this step fails,
        // a retry finds the saved order (same order ID) and just clears again.
        await state.clearDraftIfId(draft.draftId);

        const text = [
          result.alreadySubmitted
            ? `Order ${result.orderId} was already saved for this draft; nothing new was created.`
            : `Created order ${result.orderId} for ${result.customerName} on ${result.orderDate}.`,
          `${result.lineCount} line(s), total PKR ${result.totalPkr.toLocaleString("en-US")}. The draft is cleared.`,
        ].join("\n");

        return {
          content: [{ type: "text", text }],
          structuredContent: { ...result },
        };
      } catch (err) {
        console.error("submit_draft error:", err);
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "Submitting the draft failed and nothing was saved twice. Your draft is still there; please try again.",
            },
          ],
        };
      }
    }
  );

  server.registerTool(
    "bulk_import_orders",
    {
      title: "Bulk Import Orders (Background Queue)",
      description:
        "Queue a CSV of sales orders (header: customerId,productId,quantity,orderDate,notes; max 1,000 rows / 256 KB) for background import on Cloudflare Queues. Returns an importId immediately; use get_import_status to check progress and any failed rows. Counts as a write call (20 per minute per user).",
      inputSchema: BulkImportOrdersInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (args) => {
      const limited = await enforceWriteLimit(env, ctx, "bulk_import_orders");
      if (limited) return limited;

      const parsed = parseImportCsv(args.csv);
      if (!parsed.ok) {
        return {
          isError: true,
          content: [{ type: "text", text: parsed.error }],
        };
      }

      const importId = `imp_${crypto.randomUUID().slice(0, 12)}`;
      const batches = chunkRows(parsed.rows, IMPORT_BATCH_SIZE);

      try {
        await forTenant(env, ctx, (client) =>
          createImportRecord(client, ctx.orgId, ctx.userId, importId, parsed.rows.length)
        );

        const envelope = createTenantEnvelope(ctx);
        for (let i = 0; i < batches.length; i++) {
          const message: OrderImportMessage = {
            importId,
            batchIndex: i,
            rows: batches[i],
            tenant: envelope,
          };
          await env.ORDER_IMPORTS_QUEUE.send(message);
        }

        const text = [
          `Queued bulk import ${importId} for company ${ctx.orgId}.`,
          `- Rows queued: ${parsed.rows.length} across ${batches.length} batch(es).`,
          `- Call get_import_status with importId "${importId}" to track completion and any failed rows.`,
        ].join("\n");

        return {
          content: [{ type: "text", text }],
          structuredContent: {
            importId,
            status: "queued",
            totalRows: parsed.rows.length,
            batchCount: batches.length,
          },
        };
      } catch (err) {
        console.error("bulk_import_orders error:", err);
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "Could not queue bulk order import right now. Please try again.",
            },
          ],
        };
      }
    }
  );

  server.registerTool(
    "get_import_status",
    {
      title: "Get Bulk Import Status",
      description:
        "Check the status of a bulk_import_orders job you started (rows done, rows failed with reasons, and whether it has finished). Only shows imports started by the signed-in user in their active company.",
      inputSchema: GetImportStatusInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ importId }) => {
      try {
        const result = await forTenant(env, ctx, (client) =>
          getImportStatus(client, ctx.orgId, ctx.userId, importId)
        );
        if (!result.ok) {
          return {
            isError: true,
            content: [{ type: "text", text: result.error }],
          };
        }

        const s = result.status;
        const lines = [
          `Import ${s.importId}: status=${s.status} (${s.finished ? "finished" : "in progress"})`,
          `- Total rows: ${s.totalRows} | Succeeded: ${s.rowsDone} | Failed: ${s.rowsFailed}`,
        ];
        if (s.refusalReason) {
          lines.push(`- Refusal reason: ${s.refusalReason}`);
        }
        if (s.failures.length > 0) {
          lines.push("Failed rows:");
          for (const f of s.failures) {
            lines.push(`  - Row ${f.rowNumber}: ${f.reason}`);
          }
          if (s.truncatedFailures > 0) {
            lines.push(`  ...and ${s.truncatedFailures} more failed row(s).`);
          }
        }

        return {
          content: [{ type: "text", text: lines.join("\n") }],
          structuredContent: { ...s },
        };
      } catch (err) {
        console.error("get_import_status error:", err);
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "Could not read import status right now. Please try again.",
            },
          ],
        };
      }
    }
  );

  server.registerTool(
    "generate_sales_report",
    {
      title: "Generate Durable Sales Report (Task)",
      description:
        "Start the generate_sales_report Cloudflare Workflow as a standard MCP Task. Returns a task handle (runId) immediately; clients with Tasks support poll tasks/get, fetch tasks/result, cancel via tasks/cancel, or answer >12-month confirmation via tasks/update. Clients without Tasks support can pass the returned runId to get_report_status.",
      inputSchema: GenerateSalesReportTaskInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
      _meta: {
        "io.modelcontextprotocol/taskSupport": "optional",
        ui: {
          resourceUri: WIDGET_URIS.TASK_STATUS,
        },
      },
    },
    async ({ year, months, requireApproval }) => {
      try {
        const limited = await enforceWriteLimit(env, ctx, "generate_sales_report");
        if (limited) return limited;

        const started = await startSalesReport(env, ctx, year, {
          months,
          requireApproval,
        });
        const nowIso = new Date().toISOString();
        const task = {
          taskId: started.runId,
          status: "working" as const,
          statusMessage: `Queued ${started.months}-month sales report for ${started.year}.`,
          createdAt: nowIso,
          lastUpdatedAt: nowIso,
          ttl: TASK_TTL_MS,
          pollInterval: TASK_POLL_INTERVAL_MS,
        };

        return {
          task,
          content: [
            {
              type: "text",
              text: [
                `Started durable sales report task ${started.runId} for ${started.year} (${started.months} months).`,
                `- Task ID: ${started.runId}`,
                `- Status: working`,
                `- Track with tasks/get (or get_report_status as fallback).`,
              ].join("\n"),
            },
          ],
          structuredContent: {
            runId: started.runId,
            year: started.year,
            months: started.months,
            status: "working",
            progressPercent: 0,
            progressMessage: task.statusMessage,
            task,
          },
        };
      } catch (err) {
        console.error("generate_sales_report error:", err);
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "Could not start the sales report task right now. Please try again.",
            },
          ],
        };
      }
    }
  );

  server.registerTool(
    "start_sales_report",
    {
      title: "Start Durable Sales Report",
      description:
        "Start the generate_sales_report Cloudflare Workflow for a calendar year. Returns a runId immediately; use get_report_status to track progress and approve_report (company admin only) to publish.",
      inputSchema: StartSalesReportInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ year, months }) => {
      try {
        const limited = await enforceWriteLimit(env, ctx, "start_sales_report");
        if (limited) return limited;
        const quotaErr = await checkPlanQuota(1, true);
        if (quotaErr) return quotaErr;

        const started = await startSalesReport(env, ctx, year, {
          months,
          requireApproval: true,
        });
        return {
          content: [
            {
              type: "text",
              text: [
                `Started durable sales report workflow ${started.runId} for year ${started.year}.`,
                `- Status: ${started.status}`,
                `- Call get_report_status with runId "${started.runId}" to check progress and view the draft summary when ready for approval.`,
              ].join("\n"),
            },
          ],
          structuredContent: { ...started },
        };
      } catch (err) {
        console.error("start_sales_report error:", err);
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "Could not start the sales report workflow right now. Please try again.",
            },
          ],
        };
      }
    }
  );

  server.registerTool(
    "get_report_status",
    {
      title: "Get Sales Report Status",
      description:
        "Check the current step, Workflow status, any error or refusal reason, and (once computed) a concise summary of a generate_sales_report run in your active company.",
      inputSchema: GetReportStatusInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: {
        ui: {
          resourceUri: WIDGET_URIS.TASK_STATUS,
        },
      },
    },
    async ({ runId }) => {
      try {
        const result = await getReportStatus(env, ctx, runId);
        if (!result) {
          return {
            isError: true,
            content: [
              {
                type: "text",
                text: `Report run ${runId} was not found for your company.`,
              },
            ],
          };
        }

        const lines = [
          `Report ${result.runId} (${result.year}): status=${result.status}, currentStep=${result.currentStep}`,
        ];
        if (result.workflowStatus) {
          lines.push(`- Workflow runtime status: ${result.workflowStatus}`);
        }
        if (result.refusalReason) {
          lines.push(`- Refusal reason: ${result.refusalReason}`);
        }
        if (result.errorMessage) {
          lines.push(`- Error: ${result.errorMessage}`);
        }
        if (result.summary) {
          lines.push(
            `- Summary: ${result.summary.totalOrders} order(s), total revenue PKR ${result.summary.totalRevenuePkr.toLocaleString("en-US")}`
          );
          if (result.summary.byMonth.length > 0) {
            lines.push(`- Monthly breakdown: ${JSON.stringify(result.summary.byMonth)}`);
          }
          if (result.summary.byProduct.length > 0) {
            lines.push(`- Top products: ${JSON.stringify(result.summary.byProduct)}`);
          }
          if (result.summary.byCustomer.length > 0) {
            lines.push(`- Top customers: ${JSON.stringify(result.summary.byCustomer)}`);
          }
        }
        if (result.status === "awaiting_approval") {
          lines.push(
            `- Next step: an admin or owner of this company can call approve_report with runId "${result.runId}" to publish.`
          );
        }

        return {
          content: [{ type: "text", text: lines.join("\n") }],
          structuredContent: { ...result },
        };
      } catch (err) {
        console.error("get_report_status error:", err);
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "Could not read report status right now. Please try again.",
            },
          ],
        };
      }
    }
  );

  server.registerTool(
    "approve_report",
    {
      title: "Approve Sales Report",
      description:
        "Send the manager approval event to a generate_sales_report Workflow run that is awaiting_approval so its final publish step can verify live authority and publish. Company admin or owner only.",
      inputSchema: ApproveReportInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ runId }) => {
      try {
        const limited = await enforceWriteLimit(env, ctx, "approve_report");
        if (limited) return limited;

        const res = await approveReport(env, ctx, runId);
        if (!res.ok) {
          return {
            isError: true,
            content: [{ type: "text", text: res.error }],
          };
        }

        return {
          content: [
            {
              type: "text",
              text: `Approval event sent for report ${res.runId} by ${res.approvedBy}. Call get_report_status to confirm publication.`,
            },
          ],
          structuredContent: { ...res },
        };
      } catch (err) {
        console.error("approve_report error:", err);
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "Could not send approval event right now. Please try again.",
            },
          ],
        };
      }
    }
  );

  server.registerTool(
    "subscribe_events",
    {
      title: "Subscribe to Sales Events",
      description:
        "Subscribe to Stockroom sales events (order.created, sales.threshold_reached, or '*') for your active company. Stores the subscription in your UserState Durable Object and Postgres; webhook URLs must be HTTPS and non-private.",
      inputSchema: SubscribeEventsInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ eventType, deliveryMode, webhookUrl }) => {
      try {
        let validatedUrl: string | null = null;
        if (deliveryMode === "webhook") {
          if (!webhookUrl) {
            return {
              isError: true,
              content: [
                {
                  type: "text",
                  text: "webhookUrl is required when deliveryMode is 'webhook'.",
                },
              ],
            };
          }
          const checked = validateWebhookUrl(webhookUrl);
          if (!checked.ok) {
            return {
              isError: true,
              content: [{ type: "text", text: checked.error }],
            };
          }
          validatedUrl = checked.url;
        }

        await forTenant(env, ctx, async (client) => {
          await client.query(
            `INSERT INTO public.event_subscriptions (org_id, user_id, event_type, delivery_mode, webhook_url)
             VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT (org_id, user_id, event_type) DO UPDATE SET
               delivery_mode = EXCLUDED.delivery_mode,
               webhook_url = EXCLUDED.webhook_url,
               updated_at = NOW()`,
            [ctx.orgId, ctx.userId, eventType, deliveryMode, validatedUrl]
          );
        });

        const updatedAt = new Date().toISOString();
        const stub = getUserState(env, ctx);
        await stub.setEventSubscription({
          eventType,
          deliveryMode,
          webhookUrl: validatedUrl,
          updatedAt,
        });

        return {
          content: [
            {
              type: "text",
              text: `Subscribed to '${eventType}' via ${deliveryMode}${validatedUrl ? ` (${validatedUrl})` : ""} for company ${ctx.orgId}.`,
            },
          ],
          structuredContent: {
            subscribed: true,
            eventType,
            deliveryMode,
            webhookUrl: validatedUrl,
          },
        };
      } catch (err) {
        console.error("subscribe_events error:", err);
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "Could not save event subscription right now.",
            },
          ],
        };
      }
    }
  );

  server.registerTool(
    "unsubscribe_events",
    {
      title: "Unsubscribe from Sales Events",
      description: "Remove an event subscription for the signed-in user in their active company.",
      inputSchema: UnsubscribeEventsInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ eventType }) => {
      await forTenant(env, ctx, async (client) => {
        await client.query(
          `DELETE FROM public.event_subscriptions
           WHERE org_id = $1 AND user_id = $2 AND event_type = $3`,
          [ctx.orgId, ctx.userId, eventType]
        );
      });
      const stub = getUserState(env, ctx);
      const removed = await stub.removeEventSubscription(eventType);

      return {
        content: [
          {
            type: "text",
            text: `Unsubscribed from '${eventType}' (removed=${removed.removed}).`,
          },
        ],
        structuredContent: { eventType, ...removed },
      };
    }
  );

  server.registerTool(
    "list_recent_events",
    {
      title: "List Recent Sales Events",
      description:
        "Fallback tool for clients without native MCP Events push/webhook support: returns recent deduplicated company events (order.created, sales.threshold_reached) with actionable next steps.",
      inputSchema: ListRecentEventsInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ limit, eventType }) => {
      try {
        const events = await forTenant(env, ctx, (client) =>
          listRecentEvents(client, ctx.orgId, limit, eventType)
        );
        return {
          content: [
            {
              type: "text",
              text:
                events.length === 0
                  ? "No recent events for your company yet. Create an order with create_order to emit order.created."
                  : [
                      `Found ${events.length} recent event(s) for ${ctx.orgId}:`,
                      ...events.map(
                        (e) =>
                          `- [${e.eventType}] ${e.eventId} (${e.occurredAt}) -> ${frameUntrustedText("event", JSON.stringify(e))}`
                      ),
                    ].join("\n"),
            },
          ],
          structuredContent: {
            events,
            count: events.length,
          },
        };
      } catch (err) {
        console.error("list_recent_events error:", redactSecrets(String(err), [env.BETTER_AUTH_SECRET, env.REQUEST_STATE_SECRET]));
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "Could not read recent events right now.",
            },
          ],
        };
      }
    }
  );

  server.registerTool(
    "cancel_order",
    {
      title: "Cancel Sales Order (Confirmed)",
      description:
        "Cancel an existing sales order in your active company. Destructive action: first call returns an HMAC-sealed confirmationToken (and elicitation prompt) bound to this user, company, and orderId; second call must pass confirmationToken and confirmationText matching the orderId.",
      inputSchema: z.object({
        orderId: z.string().trim().min(1).max(64),
        reason: z.string().trim().min(3).max(200),
        confirmationToken: z.string().min(1).optional(),
        confirmationText: z.string().trim().optional(),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ orderId, reason, confirmationToken, confirmationText }) => {
      const startedAt = Date.now();
      const authz = checkToolAuthorization(ctx, undefined, MCP_SCOPES.ADMIN, {
        adminOnly: true,
      });
      if (!authz.allowed) {
        await recordAuditLog(env.AUTH_DB, {
          orgId: ctx.orgId,
          userId: ctx.userId,
          toolName: "cancel_order",
          status: "denied",
          durationMs: Date.now() - startedAt,
          detail: authz.error,
        });
        return {
          isError: true,
          content: [{ type: "text", text: authz.error }],
        };
      }

      const limited = await enforceWriteLimit(env, ctx, "cancel_order");
      if (limited) return limited;

      const boundArgs = { orderId, reason };
      if (!confirmationToken) {
        const sealed = await mintSealedConfirmation(
          env,
          ctx,
          "cancel_order",
          boundArgs,
          orderId
        );
        return {
          content: [
            {
              type: "text",
              text: [
                `Confirmation required to cancel order ${orderId} (reason: ${frameUntrustedText("reason", reason)}).`,
                `- Re-call cancel_order with confirmationText: "${orderId}" and confirmationToken: "${sealed.confirmationToken}" within ${sealed.expiresInSeconds}s.`,
              ].join("\n"),
            },
          ],
          structuredContent: {
            status: "input_required",
            confirmationRequired: true,
            orderId,
            confirmationWord: orderId,
            confirmationToken: sealed.confirmationToken,
            expiresInSeconds: sealed.expiresInSeconds,
          },
        };
      }

      const verified = await verifySealedConfirmation(
        env,
        ctx,
        "cancel_order",
        boundArgs,
        confirmationToken
      );
      if (!verified.ok) {
        await recordAuditLog(env.AUTH_DB, {
          orgId: ctx.orgId,
          userId: ctx.userId,
          toolName: "cancel_order",
          status: "denied",
          durationMs: Date.now() - startedAt,
          detail: verified.error,
        });
        return {
          isError: true,
          content: [{ type: "text", text: verified.error }],
        };
      }

      if (confirmationText !== verified.payload.confirmationWord) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Confirmation text must match '${verified.payload.confirmationWord}' exactly.`,
            },
          ],
        };
      }

      const updated = await forTenant(env, ctx, async (client) => {
        const res = await client.query<{ id: string; status: string }>(
          `UPDATE public.orders
           SET status = 'cancelled',
               notes = COALESCE(notes || ' | ', '') || $3
           WHERE org_id = $1 AND id = $2 AND status <> 'cancelled'
           RETURNING id, status`,
          [ctx.orgId, orderId, `Cancelled: ${reason.slice(0, 120)}`]
        );
        return res.rows[0] ?? null;
      });

      if (!updated) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Order ${orderId} was not found or is already cancelled in your company.`,
            },
          ],
        };
      }

      await recordAuditLog(env.AUTH_DB, {
        orgId: ctx.orgId,
        userId: ctx.userId,
        toolName: "cancel_order",
        status: "ok",
        durationMs: Date.now() - startedAt,
        detail: `Cancelled ${orderId}`,
      });

      return {
        content: [
          {
            type: "text",
            text: `Order ${updated.id} has been cancelled.`,
          },
        ],
        structuredContent: { cancelled: true, orderId: updated.id, status: updated.status },
      };
    }
  );

  server.registerTool(
    "list_audit_logs",
    {
      title: "List Company Audit Logs",
      description:
        "Inspect recent MCP tool audit logs (tool, user, status, duration; never secrets or PII) for your active company. Admin only.",
      inputSchema: z.object({
        limit: z.number().int().min(1).max(50).default(20),
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ limit }) => {
      const authz = checkToolAuthorization(ctx, undefined, MCP_SCOPES.ADMIN, {
        adminOnly: true,
      });
      if (!authz.allowed) {
        return {
          isError: true,
          content: [{ type: "text", text: authz.error }],
        };
      }
      const logs = await listAuditLogs(env.AUTH_DB, ctx.orgId, limit);
      return {
        content: [
          {
            type: "text",
            text:
              logs.length === 0
                ? "No audit log entries recorded yet."
                : logs
                    .map(
                      (l) =>
                        `- ${l.createdAt} | ${l.toolName} | ${l.status} | ${l.durationMs}ms${l.detail ? ` | ${l.detail}` : ""}`
                    )
                    .join("\n"),
          },
        ],
        structuredContent: { logs, count: logs.length },
      };
    }
  );

  return server;
}
