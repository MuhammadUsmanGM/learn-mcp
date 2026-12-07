import { RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { describe, expect, it } from "vitest";
import {
  ORDERS_TABLE_HTML,
  ORDER_FORM_HTML,
  SALES_CHART_HTML,
  WIDGET_URIS,
} from "../../src/widgets/generated";

describe("Step 09 — MCP Apps React Widgets & Portability", () => {
  const bundles = [
    { name: "OrdersTable", uri: WIDGET_URIS.ORDERS_TABLE, html: ORDERS_TABLE_HTML },
    { name: "SalesChart", uri: WIDGET_URIS.SALES_CHART, html: SALES_CHART_HTML },
    { name: "OrderForm", uri: WIDGET_URIS.ORDER_FORM, html: ORDER_FORM_HTML },
  ];

  it("uses the standard MCP Apps MIME type and ui:// URIs", () => {
    expect(RESOURCE_MIME_TYPE).toBe("text/html;profile=mcp-app");
    for (const b of bundles) {
      expect(b.uri.startsWith("ui://")).toBe(true);
      expect(b.uri.endsWith(".html")).toBe(true);
    }
  });

  it("builds self-contained HTML bundles with zero CDN links and zero client-specific APIs", () => {
    for (const b of bundles) {
      expect(b.html).toContain("<!doctype html>");
      expect(b.html).toContain('<div id="root"></div>');
      expect(b.html).toContain("<script>");
      // Must never rely on external CDN script/stylesheet fetches (blocked by iframe CSP)
      expect(b.html).not.toMatch(/<script[^>]+src=/i);
      expect(b.html).not.toMatch(/<link[^>]+rel=["']stylesheet["']/i);
      // Must stay portable across Claude and ChatGPT (no ChatGPT-only window.openai)
      expect(b.html).not.toContain("window.openai");
      // Must support host dark theme via :root.dark
      expect(b.html).toContain(":root.dark");
    }
  });
});
