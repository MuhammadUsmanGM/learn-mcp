import { RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { listCompanyMembersFromDb } from "./auth";
import { listAuditLogs, recordAuditLog } from "./audit";
import {
  UpgradePlanInputSchema,
  consumeCompanyQuota,
  createCheckoutSessionForOrg,
  getCompanyUsageSnapshot,
} from "./billing";
import {
  UpdateCompanySettingsInputSchema,
  getCompanySettings,
  updateCompanySettings,
} from "./company-settings";
import {
  mintSealedConfirmation,
  verifySealedConfirmation,
} from "./confirmation";
import { forTenant } from "./db";
import {
  AddToPoDraftInputSchema,
  AdjustStockInputSchema,
  CreatePurchaseOrderInputSchema,
  ListInventoryInputSchema,
  adjustProductStock,
  createPurchaseOrderRecord,
  getInventoryKpis,
  listInventoryProducts,
  listPurchaseOrders,
  listSuppliers,
} from "./inventory";
import { logToolCall } from "./observability";
import {
  SearchSalesPolicyInputSchema,
  searchSalesPolicy,
} from "./retrieval";
import {
  MCP_SCOPES,
  checkToolAuthorization,
  frameUntrustedText,
  redactSecrets,
} from "./security";
import { createTenantSkillsExtension } from "./skills";
import {
  type TenantContext,
  createCompanyInvitation,
  listUserCompanies,
  removeCompanyMember,
} from "./tenant";
import { enforceWriteLimit, getUserState } from "./user-state-client";
import {
  INV_KPI_CARD_HTML,
  PLAN_CARD_HTML,
  PO_CARD_HTML,
  REORDER_FORM_HTML,
  STOCK_TABLE_HTML,
  WEEKLY_REORDER_REVIEW_SKILL_MD,
  WIDGET_URIS,
} from "./widgets/generated";

/**
 * Stockroom Inventory — Capstone MCP Server (`learn-mcp-step-21`).
 *
 * Core:
 * - Multi-tenant OAuth + D1 + forced RLS (`forTenant`) + per-company D1/Neon isolation
 * - Intent-driven Generative UI widgets (`stock-table`, `reorder-form`, `po-card`, `inv-kpi-card`)
 * - Security hardening (sealed confirmations, prompt-injection framing, audit logs)
 * - Structured observability (`logToolCall`)
 *
 * Justified Extras:
 * 1. Search by meaning (`search_supplier_policies` via pgvector with citations/abstention)
 * 2. Know-how (`weekly-reorder-review` + `company-playbook` Skills over MCP + `get_reorder_playbook` fallback)
 * 3. Consistent per-user & per-company state (`UserState` DO for PO drafts/rate limits + `CompanyBilling` DO for plan quotas)
 */
export function createServer(
  env: Env,
  ctx: TenantContext,
  baseURL: string
): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-21",
    version: "1.0.0",
  });

  createTenantSkillsExtension(env, ctx).attach(server);

  const strictCspMeta = {
    ui: {
      csp: {
        connectDomains: [] as string[],
        resourceDomains: [] as string[],
      },
    },
  };

  server.registerResource(
    "Stockroom Inventory Table",
    WIDGET_URIS.STOCK_TABLE,
    {
      description: "Interactive stock levels table with low-stock badges and SKU filtering.",
      mimeType: RESOURCE_MIME_TYPE,
      _meta: strictCspMeta,
    },
    async () => ({
      contents: [
        {
          uri: WIDGET_URIS.STOCK_TABLE,
          mimeType: RESOURCE_MIME_TYPE,
          text: STOCK_TABLE_HTML,
          _meta: strictCspMeta,
        },
      ],
    })
  );

  server.registerResource(
    "Stockroom Reorder Form",
    WIDGET_URIS.REORDER_FORM,
    {
      description: "Interactive purchase-order reorder form for adding SKUs to a PO draft.",
      mimeType: RESOURCE_MIME_TYPE,
      _meta: strictCspMeta,
    },
    async () => ({
      contents: [
        {
          uri: WIDGET_URIS.REORDER_FORM,
          mimeType: RESOURCE_MIME_TYPE,
          text: REORDER_FORM_HTML,
          _meta: strictCspMeta,
        },
      ],
    })
  );

  server.registerResource(
    "Stockroom Purchase Orders",
    WIDGET_URIS.PO_CARD,
    {
      description: "Purchase order status and spend cards for the signed-in company.",
      mimeType: RESOURCE_MIME_TYPE,
      _meta: strictCspMeta,
    },
    async () => ({
      contents: [
        {
          uri: WIDGET_URIS.PO_CARD,
          mimeType: RESOURCE_MIME_TYPE,
          text: PO_CARD_HTML,
          _meta: strictCspMeta,
        },
      ],
    })
  );

  server.registerResource(
    "Stockroom Inventory KPIs",
    WIDGET_URIS.INV_KPI_CARD,
    {
      description: "Executive inventory KPI card showing valuation, low-stock alerts, and open POs.",
      mimeType: RESOURCE_MIME_TYPE,
      _meta: strictCspMeta,
    },
    async () => ({
      contents: [
        {
          uri: WIDGET_URIS.INV_KPI_CARD,
          mimeType: RESOURCE_MIME_TYPE,
          text: INV_KPI_CARD_HTML,
          _meta: strictCspMeta,
        },
      ],
    })
  );

  server.registerResource(
    "Stockroom Plan & Usage",
    WIDGET_URIS.PLAN_CARD,
    {
      description: "Company plan and monthly tool-call usage card.",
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

  async function checkPlanQuota(cost = 1) {
    const quota = await consumeCompanyQuota(env, ctx, cost, false);
    if (quota.allowed) return null;
    return {
      isError: true as const,
      content: [
        {
          type: "text" as const,
          text: `PLAN_LIMIT_REACHED: ${quota.snapshot.usedCalls}/${quota.snapshot.limitCalls} calls used on ${quota.snapshot.planName}. Ask 'upgrade my plan to pro' to continue.`,
        },
      ],
    };
  }

  // 1. Inventory KPIs (Generative UI -> inv-kpi-card)
  server.registerTool(
    "get_inventory_kpis",
    {
      title: "Get Inventory KPIs",
      description:
        "Show the executive Inventory KPI Card widget with stock valuation, active SKUs, low-stock alert count, open purchase orders, and active PO draft count for the signed-in company.",
      inputSchema: z.object({}),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: { ui: { resourceUri: WIDGET_URIS.INV_KPI_CARD } },
    },
    async () => {
      const start = performance.now();
      const quotaErr = await checkPlanQuota(1);
      if (quotaErr) return quotaErr;

      const draft = await getUserState(env, ctx).getDraft().catch(() => null);
      const kpis = await getInventoryKpis(
        env.AUTH_DB,
        ctx.orgId,
        draft?.items.length ?? 0
      );
      logToolCall({
        tool: "get_inventory_kpis",
        orgId: ctx.orgId,
        userId: ctx.userId,
        requestId: ctx.requestId,
        durationMs: performance.now() - start,
        status: "ok",
      });
      return {
        structuredContent: kpis as unknown as Record<string, unknown>,
        content: [
          {
            type: "text",
            text: `Inventory KPIs: PKR ${Math.round(kpis.stockValuationPkr).toLocaleString("en-US")} across ${kpis.totalSkus} SKUs (${kpis.totalUnitsOnHand} units), ${kpis.lowStockCount} low-stock alert(s), ${kpis.openPoCount} open PO(s) (PKR ${Math.round(kpis.openPoSpendPkr).toLocaleString("en-US")}), ${kpis.draftItemCount} PO draft line(s).`,
          },
        ],
      };
    }
  );

  // 2. Stock Table (Generative UI -> stock-table)
  server.registerTool(
    "list_inventory_products",
    {
      title: "List Inventory Products",
      description:
        "Show the interactive Stock Table widget of products, on-hand quantities, reorder thresholds, and preferred suppliers for the signed-in company. Set lowStockOnly=true to highlight items needing reorder.",
      inputSchema: ListInventoryInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: { ui: { resourceUri: WIDGET_URIS.STOCK_TABLE } },
    },
    async (args) => {
      const quotaErr = await checkPlanQuota(1);
      if (quotaErr) return quotaErr;

      const data = await listInventoryProducts(env.AUTH_DB, ctx.orgId, args);
      return {
        structuredContent: data as unknown as Record<string, unknown>,
        content: [
          {
            type: "text",
            text:
              data.count === 0
                ? "No inventory products matched your filter."
                : data.products
                    .map(
                      (p) =>
                        `${p.sku} (${p.name}): ${p.qtyOnHand} on hand (reorder at ${p.reorderPoint})${p.lowStock ? " [LOW STOCK]" : ""}`
                    )
                    .join("\n"),
          },
        ],
      };
    }
  );

  // 3. Suppliers list
  server.registerTool(
    "list_suppliers",
    {
      title: "List Suppliers",
      description:
        "List approved suppliers, lead times, and payment terms for the signed-in company.",
      inputSchema: z.object({}),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      const quotaErr = await checkPlanQuota(1);
      if (quotaErr) return quotaErr;

      const suppliers = await listSuppliers(env.AUTH_DB, ctx.orgId);
      return {
        structuredContent: { count: suppliers.length, suppliers },
        content: [
          {
            type: "text",
            text: suppliers
              .map((s) => `${s.id}: ${s.name} (${s.leadTimeDays}d lead, ${s.paymentTerms})`)
              .join("\n"),
          },
        ],
      };
    }
  );

  // 4. Purchase Orders Card (Generative UI -> po-card)
  server.registerTool(
    "list_purchase_orders",
    {
      title: "List Purchase Orders",
      description:
        "Show the Purchase Orders card widget with supplier, status, and total PKR cost for the signed-in company.",
      inputSchema: z.object({}),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: { ui: { resourceUri: WIDGET_URIS.PO_CARD } },
    },
    async () => {
      const quotaErr = await checkPlanQuota(1);
      if (quotaErr) return quotaErr;

      const purchaseOrders = await listPurchaseOrders(env.AUTH_DB, ctx.orgId);
      return {
        structuredContent: { count: purchaseOrders.length, purchaseOrders },
        content: [
          {
            type: "text",
            text:
              purchaseOrders.length === 0
                ? "No purchase orders found."
                : purchaseOrders
                    .map(
                      (po) =>
                        `${po.id} | ${po.supplierName} | ${po.status} | PKR ${Math.round(po.totalCostPkr).toLocaleString("en-US")}`
                    )
                    .join("\n"),
          },
        ],
      };
    }
  );

  // 5. Reorder Form (Generative UI -> reorder-form)
  server.registerTool(
    "open_reorder_form",
    {
      title: "Open Reorder Form",
      description:
        "Open the interactive Reorder Form widget pre-populated with the signed-in company's suppliers and products.",
      inputSchema: z.object({}),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: { ui: { resourceUri: WIDGET_URIS.REORDER_FORM } },
    },
    async () => {
      const quotaErr = await checkPlanQuota(1);
      if (quotaErr) return quotaErr;

      const [suppliers, inv] = await Promise.all([
        listSuppliers(env.AUTH_DB, ctx.orgId),
        listInventoryProducts(env.AUTH_DB, ctx.orgId, { lowStockOnly: false }),
      ]);
      const payload = {
        suppliers: suppliers.map((s) => ({
          id: s.id,
          name: s.name,
          leadTimeDays: s.leadTimeDays,
        })),
        products: inv.products.map((p) => ({
          id: p.id,
          sku: p.sku,
          name: p.name,
          unitCostPkr: p.unitCostPkr,
          preferredSupplierId: p.preferredSupplierId,
        })),
      };
      return {
        structuredContent: payload,
        content: [
          {
            type: "text",
            text: `Opened Reorder Form with ${payload.suppliers.length} supplier(s) and ${payload.products.length} product(s).`,
          },
        ],
      };
    }
  );

  // 6. Per-user PO Draft (Extra: Durable Object UserState)
  server.registerTool(
    "add_to_po_draft",
    {
      title: "Add Item to PO Draft",
      description:
        "Add a product and quantity to the signed-in user's persistent purchase-order draft in their UserState Durable Object.",
      inputSchema: AddToPoDraftInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (args) => {
      const limited = await enforceWriteLimit(env, ctx, "add_to_po_draft");
      if (limited) return limited;
      const quotaErr = await checkPlanQuota(1);
      if (quotaErr) return quotaErr;

      const inv = await listInventoryProducts(env.AUTH_DB, ctx.orgId, {
        lowStockOnly: false,
      });
      const prod = inv.products.find((p) => p.id === args.productId || p.sku === args.productId);
      if (!prod) {
        return {
          isError: true,
          content: [{ type: "text", text: `Product '${args.productId}' not found.` }],
        };
      }

      const draftRes = await getUserState(env, ctx).addItem(
        {
          productId: prod.id,
          productName: prod.name,
          quantity: args.quantity,
          unitPricePkr: prod.unitCostPkr,
        },
        {
          customerId: args.supplierId,
          notes: args.notes,
        }
      );

      if (!draftRes.ok) {
        return { isError: true, content: [{ type: "text", text: draftRes.error }] };
      }

      return {
        structuredContent: draftRes.draft as unknown as Record<string, unknown>,
        content: [
          {
            type: "text",
            text: `Added ${args.quantity} x ${prod.sku} to your PO draft (${draftRes.draft.items.length} line(s) total).`,
          },
        ],
      };
    }
  );

  // 7. Create Purchase Order (Sealed confirmation before spend)
  server.registerTool(
    "create_purchase_order",
    {
      title: "Create Purchase Order",
      description:
        "Submit a purchase order for the signed-in company. Requires sealed confirmation token before creating the order.",
      inputSchema: CreatePurchaseOrderInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (args) => {
      const authz = checkToolAuthorization(ctx, undefined, MCP_SCOPES.WRITE);
      if (!authz.allowed) {
        await recordAuditLog(env.AUTH_DB, {
          orgId: ctx.orgId,
          userId: ctx.userId,
          toolName: "create_purchase_order",
          status: "denied",
          durationMs: 0,
          detail: authz.error,
        });
        return { isError: true, content: [{ type: "text", text: authz.error }] };
      }

      if (!args.confirmToken) {
        const sealed = await mintSealedConfirmation(
          env,
          ctx,
          "create_purchase_order",
          {
            supplierId: args.supplierId,
            productId: args.productId,
            quantity: args.quantity,
          },
          "CONFIRM_PO"
        );
        return {
          structuredContent: {
            status: "input_required",
            confirmToken: sealed.confirmationToken,
            expiresInSeconds: sealed.expiresInSeconds,
          },
          content: [
            {
              type: "text",
              text: `CONFIRMATION_REQUIRED: Confirm creating PO for ${args.quantity} units of ${args.productId} from ${args.supplierId} by re-calling with confirmToken "${sealed.confirmationToken}".`,
            },
          ],
        };
      }

      const verified = await verifySealedConfirmation(
        env,
        ctx,
        "create_purchase_order",
        {
          supplierId: args.supplierId,
          productId: args.productId,
          quantity: args.quantity,
        },
        args.confirmToken
      );
      if (!verified.ok) {
        return { isError: true, content: [{ type: "text", text: verified.error }] };
      }

      const created = await createPurchaseOrderRecord(env.AUTH_DB, ctx.orgId, {
        supplierId: args.supplierId,
        productId: args.productId,
        quantity: args.quantity,
        notes: args.notes ? frameUntrustedText("po_notes", args.notes) : undefined,
      });
      if (!created.ok) {
        return { isError: true, content: [{ type: "text", text: created.error }] };
      }

      await recordAuditLog(env.AUTH_DB, {
        orgId: ctx.orgId,
        userId: ctx.userId,
        toolName: "create_purchase_order",
        status: "ok",
        durationMs: 0,
        detail: `Created ${created.poId}`,
      });

      return {
        structuredContent: created,
        content: [
          {
            type: "text",
            text: `Created Purchase Order ${created.poId} with ${created.supplierName} for PKR ${Math.round(created.totalCostPkr).toLocaleString("en-US")}.`,
          },
        ],
      };
    }
  );

  // 8. Adjust Stock (Sealed confirmation for negative adjustments)
  server.registerTool(
    "adjust_stock",
    {
      title: "Adjust Stock Level",
      description:
        "Adjust on-hand quantity for a product in the signed-in company. Negative adjustments require a sealed confirmation token.",
      inputSchema: AdjustStockInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (args) => {
      if (args.delta < 0 && !args.confirmToken) {
        const sealed = await mintSealedConfirmation(
          env,
          ctx,
          "adjust_stock",
          { productId: args.productId, delta: args.delta },
          "CONFIRM_ADJUST"
        );
        return {
          structuredContent: {
            status: "input_required",
            confirmToken: sealed.confirmationToken,
          },
          content: [
            {
              type: "text",
              text: `CONFIRMATION_REQUIRED: Reducing stock by ${Math.abs(args.delta)} requires confirmToken "${sealed.confirmationToken}".`,
            },
          ],
        };
      }

      if (args.delta < 0 && args.confirmToken) {
        const verified = await verifySealedConfirmation(
          env,
          ctx,
          "adjust_stock",
          { productId: args.productId, delta: args.delta },
          args.confirmToken
        );
        if (!verified.ok) {
          return { isError: true, content: [{ type: "text", text: verified.error }] };
        }
      }

      const res = await adjustProductStock(env.AUTH_DB, ctx.orgId, args.productId, args.delta);
      if (!res.ok) {
        return { isError: true, content: [{ type: "text", text: res.error }] };
      }

      await recordAuditLog(env.AUTH_DB, {
        orgId: ctx.orgId,
        userId: ctx.userId,
        toolName: "adjust_stock",
        status: "ok",
        durationMs: 0,
        detail: `${res.sku} delta=${args.delta}`,
      });

      return {
        structuredContent: res,
        content: [
          {
            type: "text",
            text: `Adjusted ${res.sku} by ${args.delta > 0 ? `+${args.delta}` : args.delta}. New quantity on hand: ${res.newQty}.`,
          },
        ],
      };
    }
  );

  // 9. Extra: Search by Meaning (pgvector retrieval with citations/abstention)
  server.registerTool(
    "search_supplier_policies",
    {
      title: "Search Supplier & Cold-Chain Policies",
      description:
        "Search company supplier terms, cold-chain handling rules, and return policies by meaning using pgvector. Returns cited passages (documentId, line) or abstains when undocumented.",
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
        const res = await forTenant(env, ctx, (client) =>
          searchSalesPolicy(client, env, ctx.orgId, args)
        );
        return {
          structuredContent: res as unknown as Record<string, unknown>,
          content: [
            {
              type: "text",
              text:
                res.abstained
                  ? `Abstained: ${res.message}`
                  : res.passages
                      .map((m) => `[${m.documentId}:${m.line}] ${m.content}`)
                      .join("\n"),
            },
          ],
        };
      } catch (err) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Policy search unavailable: ${redactSecrets(err instanceof Error ? err.message : String(err))}`,
            },
          ],
        };
      }
    }
  );

  // 10. Extra: Skills Fallback (for clients without Skills over MCP)
  server.registerTool(
    "get_reorder_playbook",
    {
      title: "Get Weekly Reorder Playbook",
      description:
        "Plain-tool fallback returning the company's weekly-reorder-review playbook for clients that do not support the MCP Skills extension.",
      inputSchema: z.object({}),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => ({
      structuredContent: { skill: "weekly-reorder-review", markdown: WEEKLY_REORDER_REVIEW_SKILL_MD },
      content: [{ type: "text", text: WEEKLY_REORDER_REVIEW_SKILL_MD }],
    })
  );

  // 11. Plan & Upgrade (Core billing + pricing)
  server.registerTool(
    "get_my_plan",
    {
      title: "Get My Plan & Usage",
      description:
        "Show the signed-in company's Stockroom Inventory plan, monthly call usage, and remaining allowance.",
      inputSchema: z.object({}),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: { ui: { resourceUri: WIDGET_URIS.PLAN_CARD } },
    },
    async () => {
      const snap = await getCompanyUsageSnapshot(env, ctx);
      return {
        structuredContent: snap as unknown as Record<string, unknown>,
        content: [
          {
            type: "text",
            text: `Plan: ${snap.planName} (${snap.status}) · ${snap.usedCalls}/${snap.limitCalls} monthly calls used.`,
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
        "Open Stripe Checkout (test mode) outside the chat via URL-mode elicitation to upgrade the company plan.",
      inputSchema: UpgradePlanInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async (args) => {
      const session = await createCheckoutSessionForOrg(env, ctx, args.planId, baseURL);
      if (!session.ok) {
        return { isError: true, content: [{ type: "text", text: session.error }] };
      }
      return {
        structuredContent: {
          status: "input_required",
          mode: "url",
          checkoutUrl: session.checkoutUrl,
        },
        content: [
          {
            type: "text",
            text: `Complete your ${args.planId.toUpperCase()} upgrade on Stripe Checkout outside the chat: ${session.checkoutUrl}`,
          },
        ],
      };
    }
  );

  // 12. Settings & Audit Logs (Admin)
  server.registerTool(
    "get_company_settings",
    {
      title: "Get Company Settings",
      description: "Read the signed-in company's KV-cached settings.",
      inputSchema: z.object({}),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      const settings = await getCompanySettings(env, ctx);
      return {
        structuredContent: settings as unknown as Record<string, unknown>,
        content: [{ type: "text", text: JSON.stringify(settings) }],
      };
    }
  );

  server.registerTool(
    "update_company_settings",
    {
      title: "Update Company Settings",
      description: "Update the signed-in company's settings (admin only).",
      inputSchema: UpdateCompanySettingsInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      const authz = checkToolAuthorization(ctx, undefined, MCP_SCOPES.ADMIN, {
        adminOnly: true,
      });
      if (!authz.allowed) {
        return {
          isError: true,
          content: [{ type: "text", text: `Forbidden (403): ${authz.error}` }],
        };
      }
      const updated = await updateCompanySettings(env, ctx, args);
      return {
        structuredContent: updated as unknown as Record<string, unknown>,
        content: [{ type: "text", text: "Updated company settings." }],
      };
    }
  );

  server.registerTool(
    "list_my_companies",
    {
      title: "List My Companies",
      description:
        "List companies the signed-in user belongs to, along with their role and tier.",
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
      return {
        structuredContent: { count: companies.length, companies },
        content: [{ type: "text", text: JSON.stringify(companies) }],
      };
    }
  );

  server.registerTool(
    "invite_member",
    {
      title: "Invite Company Member",
      description: "Invite a user by email to the signed-in company (admin only).",
      inputSchema: z.object({
        email: z.string().email(),
        role: z.enum(["admin", "member"]).default("member"),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (args) => {
      const authz = checkToolAuthorization(ctx, undefined, MCP_SCOPES.ADMIN, {
        adminOnly: true,
      });
      if (!authz.allowed) {
        return {
          isError: true,
          content: [{ type: "text", text: `Forbidden (403): ${authz.error}` }],
        };
      }
      const inv = await createCompanyInvitation(
        env.AUTH_DB,
        ctx,
        args.email,
        args.role
      );
      return {
        structuredContent: { invitationId: inv.invitationId, email: inv.email, role: inv.role },
        content: [{ type: "text", text: `Invited ${inv.email} (${inv.invitationId}).` }],
      };
    }
  );

  server.registerTool(
    "list_company_members",
    {
      title: "List Company Members",
      description: "List members and roles in the signed-in company (admin only).",
      inputSchema: z.object({}),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      const authz = checkToolAuthorization(ctx, undefined, MCP_SCOPES.ADMIN, {
        adminOnly: true,
      });
      if (!authz.allowed) {
        return {
          isError: true,
          content: [{ type: "text", text: `Forbidden (403): ${authz.error}` }],
        };
      }
      const members = await listCompanyMembersFromDb(env.AUTH_DB, ctx.orgId);
      return {
        structuredContent: { count: members.length, members },
        content: [{ type: "text", text: JSON.stringify(members) }],
      };
    }
  );

  server.registerTool(
    "remove_member",
    {
      title: "Remove Company Member",
      description: "Remove a user by email from the signed-in company (admin only).",
      inputSchema: z.object({
        email: z.string().email(),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (args) => {
      const authz = checkToolAuthorization(ctx, undefined, MCP_SCOPES.ADMIN, {
        adminOnly: true,
      });
      if (!authz.allowed) {
        return {
          isError: true,
          content: [{ type: "text", text: `Forbidden (403): ${authz.error}` }],
        };
      }
      const res = await removeCompanyMember(env.AUTH_DB, ctx, args.email);
      if (!res.ok) {
        return { isError: true, content: [{ type: "text", text: res.error }] };
      }
      return {
        structuredContent: { removed: true, email: args.email },
        content: [{ type: "text", text: `Removed user ${args.email}.` }],
      };
    }
  );

  server.registerTool(
    "list_audit_logs",
    {
      title: "List Audit Logs",
      description: "List recent security & tool audit entries for the signed-in company.",
      inputSchema: z.object({}),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      const logs = await listAuditLogs(env.AUTH_DB, ctx.orgId);
      return {
        structuredContent: { count: logs.length, logs },
        content: [{ type: "text", text: `${logs.length} audit log entry(ies).` }],
      };
    }
  );

  return server;
}
