import fs from "node:fs";
import path from "node:path";

interface DashboardPrompt {
  id: string;
  prompt: string;
  expectedTool: string;
  expectedWidget: string | null;
}

function main() {
  const rootDir = path.join(import.meta.dirname, "..");
  const prompts = JSON.parse(
    fs.readFileSync(path.join(rootDir, "evals", "dashboard-prompts.json"), "utf8")
  ) as DashboardPrompt[];

  if (prompts.length !== 20) {
    throw new Error(`Expected 20 dashboard prompts, found ${prompts.length}.`);
  }

  const serverSrc = fs.readFileSync(path.join(rootDir, "src", "server.ts"), "utf8");
  const generatedSrc = fs.readFileSync(
    path.join(rootDir, "src", "widgets", "generated.ts"),
    "utf8"
  );

  for (const p of prompts) {
    if (!serverSrc.includes(`"${p.expectedTool}"`)) {
      throw new Error(`Prompt ${p.id} references missing tool: ${p.expectedTool}`);
    }
    if (p.expectedWidget && !generatedSrc.includes(p.expectedWidget)) {
      throw new Error(`Prompt ${p.id} references missing widget: ${p.expectedWidget}`);
    }
  }

  console.log(
    `Dashboard eval PASSED: ${prompts.length}/20 intent prompts mapped to registered tools & widgets.`
  );
}

main();
