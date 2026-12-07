import fs from "node:fs";
import path from "node:path";

interface CapstonePrompt {
  id: string;
  role: "worker" | "manager";
  prompt: string;
  expectedTool: string;
  expectedWidget: string | null;
}

function main() {
  const rootDir = path.join(import.meta.dirname, "..");
  const prompts = JSON.parse(
    fs.readFileSync(path.join(rootDir, "evals", "capstone-prompts.json"), "utf8")
  ) as CapstonePrompt[];

  if (prompts.length !== 25) {
    throw new Error(`Expected 25 capstone prompts, found ${prompts.length}.`);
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
    `Capstone eval PASSED: ${prompts.length}/25 worker & manager prompts mapped to registered tools & widgets.`
  );
}

main();
