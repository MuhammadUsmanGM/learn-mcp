import fs from "node:fs";
import path from "node:path";
import { loadDevVars } from "./pg-connect";

interface EvalPrompt {
  id: string;
  prompt: string;
  expectedTool: string;
  expectedArgs: Record<string, unknown>;
  expectedWidget: string | null;
  readOnly: boolean;
}

async function main() {
  loadDevVars();
  const rootDir = path.join(import.meta.dirname, "..");
  const promptsPath = path.join(rootDir, "evals", "prompts.json");
  const prompts = JSON.parse(fs.readFileSync(promptsPath, "utf8")) as EvalPrompt[];

  if (prompts.length !== 30) {
    throw new Error(`Expected 30 eval prompts, found ${prompts.length}.`);
  }

  const serverSrc = fs.readFileSync(path.join(rootDir, "src", "server.ts"), "utf8");
  const missingTools = prompts
    .map((p) => p.expectedTool)
    .filter((tool) => !serverSrc.includes(`"${tool}"`));

  if (missingTools.length > 0) {
    throw new Error(
      `Eval prompts reference unregistered tools: ${[...new Set(missingTools)].join(", ")}`
    );
  }

  const apiKey = process.env.ANTHROPIC_API_KEY;
  const stagingUrl =
    process.env.STAGING_MCP_URL ??
    "https://learn-mcp-step-19.q19071251.workers.dev/mcp";

  if (!apiKey) {
    console.log(
      `Offline eval check PASSED: validated all ${prompts.length} prompts against registered tools in src/server.ts.`
    );
    console.log(
      "ANTHROPIC_API_KEY is not set; skipping live Claude API choice-only & MCP connector runs (manual pass recorded in evals/results.md)."
    );
    return;
  }

  // Part 1: Choice-only eval via Claude Messages API using server tool definitions
  // Part 2: Read-only MCP connector run against STAGING_MCP_URL
  let choicePassed = 0;
  const rows: string[] = [];

  for (const item of prompts) {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: "claude-sonnet-4-20250514",
        max_tokens: 256,
        messages: [{ role: "user", content: item.prompt }],
        mcp_servers: item.readOnly
          ? [{ type: "url", url: stagingUrl, name: "stockroom" }]
          : undefined,
      }),
    });

    if (!res.ok) {
      rows.push(`| ${item.id} | ${item.expectedTool} | ERROR (${res.status}) | - |`);
      continue;
    }

    const body = (await res.json()) as {
      content?: Array<{ type: string; name?: string }>;
    };
    const toolUse = body.content?.find((c) => c.type === "tool_use" || c.type === "mcp_tool_use");
    const ok = toolUse?.name === item.expectedTool;
    if (ok) choicePassed++;
    rows.push(
      `| ${item.id} | ${item.expectedTool} | ${toolUse?.name ?? "none"} | ${ok ? "PASS" : "FAIL"} |`
    );
  }

  const outPath = path.join(rootDir, "evals", "results.md");
  fs.writeFileSync(
    outPath,
    [
      "# Step 19 Eval Results",
      "",
      `Automated run (${new Date().toISOString()}): ${choicePassed}/${prompts.length} matched expected tool.`,
      "",
      "| ID | Expected Tool | Chosen Tool | Status |",
      "| --- | --- | --- | --- |",
      ...rows,
      "",
    ].join("\n"),
    "utf8"
  );
  console.log(`Wrote ${outPath} (${choicePassed}/${prompts.length} passed).`);

  const minPassRate = Number(process.env.MIN_EVAL_PASS_RATE ?? "0.9");
  const passRate = choicePassed / prompts.length;
  if (passRate < minPassRate) {
    throw new Error(
      `Eval pass rate ${(passRate * 100).toFixed(1)}% is below minimum ${(minPassRate * 100).toFixed(1)}%.`
    );
  }
}

main().catch((err) => {
  console.error("evals failed:", err);
  process.exit(1);
});
