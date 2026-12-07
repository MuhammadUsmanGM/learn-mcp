import { describe, expect, it } from "vitest";
import dashboardPrompts from "../../evals/dashboard-prompts.json";
import { GetSalesKpisInputSchema } from "../../src/sales-queries";
import { KPI_CARD_HTML, WIDGET_URIS } from "../../src/widgets/generated";

describe("Step 19 — Intent-Driven Generative UI Dashboard", () => {
  it("bundles ui://stockroom/kpi-card.html as a self-contained HTML widget", () => {
    expect(WIDGET_URIS.KPI_CARD).toBe("ui://stockroom/kpi-card.html");
    expect(KPI_CARD_HTML).toContain("<!doctype html>");
    expect(KPI_CARD_HTML).toContain("Stockroom Sales & Operations KPI Card");
  });

  it("enforces no caller-supplied orgId/userId in GetSalesKpisInputSchema", () => {
    const shape = Object.keys(GetSalesKpisInputSchema.shape);
    expect(shape).not.toContain("orgId");
    expect(shape).not.toContain("userId");

    const parsed = GetSalesKpisInputSchema.parse({
      dateFrom: "2026-07-01",
      dateTo: "2026-09-30",
      periodLabel: "Q3 2026",
    });
    expect(parsed.includeOperations).toBe(true);
  });

  it("contains 20 dashboard eval prompts covering all 5 composable widgets", () => {
    expect(dashboardPrompts).toHaveLength(20);
    const widgets = new Set(
      dashboardPrompts.map((p) => p.expectedWidget).filter(Boolean)
    );
    expect(widgets.size).toBe(5);
  });
});
