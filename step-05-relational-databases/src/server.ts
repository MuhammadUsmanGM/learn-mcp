import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
  type AuthenticatedIdentity,
  listCompanyMembersFromDb,
} from "./auth";
import { withPgClient } from "./db";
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
 * company (orgId), userId, and live D1 role. Never accepts SQL, orgId, or userId as tool input.
 */
export function createServer(
  env: Env,
  identity: AuthenticatedIdentity
): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-05",
    version: "0.1.0",
  });

  server.registerTool(
    "describe_schema",
    {
      title: "Describe Sales Database Schema",
      description:
        "Inspect Stockroom's normalized 3NF Postgres sales schema (tables, columns, primary keys, and foreign keys) without returning sample rows. Use this when the user asks how the database is structured or how tables relate.",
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
        const schema = await withPgClient(env.DATABASE_URL, (client) =>
          describeSchemaFromDb(client)
        );

        const summary = [
          "Stockroom 3NF Sales Schema (Neon Postgres):",
          ...schema.tables.map(
            (t) =>
              `- public.${t.table} | PK: (${t.primaryKey.join(", ")}) | FKs: ${
                t.foreignKeys.length > 0 ? t.foreignKeys.join("; ") : "none"
              } | Columns: ${t.columns.map((c) => `${c.name}:${c.type}`).join(", ")}`
          ),
          "",
          "Design notes:",
          ...schema.designNotes.map((n) => `- ${n}`),
        ].join("\n");

        return {
          content: [{ type: "text", text: summary }],
          structuredContent: schema,
        };
      } catch (err) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Could not read schema from Neon Postgres: ${err instanceof Error ? err.message : String(err)}`,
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
        "Run one of ten pre-reviewed, parameterized sales queries against Neon Postgres for the signed-in company (monthly_revenue, top_products, best_customers, revenue_by_category, revenue_by_city, average_order_value, order_status_breakdown, repeat_customers, price_variance_vs_catalog, quarterly_summary). Never accepts arbitrary SQL.",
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
        const result = await withPgClient(env.DATABASE_URL, (client) =>
          runBusinessQuestion(client, identity.orgId, question)
        );

        const text =
          result.rowCount === 0
            ? `${result.title}: no sales rows found for company ${identity.orgId}. Run the seed script (npm run pg:seed-org -- ${identity.orgId}) to load sample sales data for this company.`
            : [
                `${result.title} (${result.rowCount} row(s), company ${identity.orgId}):`,
                result.description,
                JSON.stringify(result.rows, null, 2),
              ].join("\n");

        return {
          content: [{ type: "text", text }],
          structuredContent: result,
        };
      } catch (err) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Business question "${question}" failed: ${err instanceof Error ? err.message : String(err)}`,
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
        "Compare the old flat spreadsheet table (staging.flat_sales) against the normalized 3NF tables for the signed-in company to demonstrate update anomalies, non-atomic 1NF cells, and historical vs. catalog prices.",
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
        const result = await withPgClient(env.DATABASE_URL, (client) =>
          runDesignComparison(client, identity.orgId, comparison)
        );

        const text = [
          `Comparison: ${result.comparison} — ${result.anomalyType}`,
          result.explanation,
          "",
          `Flat spreadsheet (staging.flat_sales): ${JSON.stringify(result.flatResult)}`,
          `Normalized 3NF tables: ${JSON.stringify(result.normalizedResult)}`,
        ].join("\n");

        return {
          content: [{ type: "text", text }],
          structuredContent: result,
        };
      } catch (err) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Design comparison "${comparison}" failed: ${err instanceof Error ? err.message : String(err)}`,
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
