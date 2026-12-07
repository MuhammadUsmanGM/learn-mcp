import fs from "node:fs";
import path from "node:path";
import {
  EMBEDDING_MODEL,
  assertEmbeddingDimensions,
  cosineSimilarity,
  deterministicEmbed,
} from "../src/embeddings";
import {
  COMPANY_A_POLICIES,
  COMPANY_B_POLICIES,
  SAMPLE_PRODUCTS,
  type SeedPolicyDocument,
  splitIntoPassages,
} from "../src/policies-seed";
import {
  DEFAULT_DETERMINISTIC_THRESHOLD,
  DEFAULT_POLICY_THRESHOLD,
} from "../src/retrieval";
import { loadDevVars } from "./pg-connect";

interface PolicyEvalCase {
  id: string;
  company: "company_a" | "company_b";
  question: string;
  expected: "abstain" | { documentId: string; line: number };
}

interface ProductCodeEvalCase {
  id: string;
  query: string;
  expectedSku: string;
}

interface RetrievalEvalFile {
  policyQuestions: PolicyEvalCase[];
  productCodeQuestions: ProductCodeEvalCase[];
  productMeaningQuestions: ProductCodeEvalCase[];
}

interface IndexedPassage {
  documentId: string;
  line: number;
  content: string;
  vector: number[];
}

async function embedViaWorkersAiRest(
  accountId: string,
  apiToken: string,
  texts: string[]
): Promise<number[][]> {
  const url = `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${EMBEDDING_MODEL}`;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ text: texts }),
  });

  if (!res.ok) {
    const body = await res.text();
    throw new Error(`Workers AI REST call failed (${res.status}): ${body}`);
  }

  const json = (await res.json()) as {
    success?: boolean;
    result?: { data?: number[][] };
  };

  if (!json.success || !json.result?.data) {
    throw new Error("Workers AI returned an invalid embedding response.");
  }

  return assertEmbeddingDimensions(json.result.data, texts.length);
}

async function indexCompany(
  docs: SeedPolicyDocument[],
  embedFn: (texts: string[]) => Promise<number[][]>
): Promise<IndexedPassage[]> {
  const flat: Array<{ documentId: string; line: number; content: string }> = [];
  for (const doc of docs) {
    for (const p of splitIntoPassages(doc.rawText)) {
      flat.push({ documentId: doc.documentId, line: p.line, content: p.content });
    }
  }
  const vectors = await embedFn(flat.map((p) => p.content));
  return flat.map((p, idx) => ({ ...p, vector: vectors[idx] }));
}

function lexicalScore(query: string, sku: string, name: string, desc: string): number {
  const q = query.trim().toLowerCase();
  if (sku.toLowerCase() === q) return 1.0;
  if (sku.toLowerCase().includes(q)) return 0.85;
  const hay = `${sku} ${name} ${desc}`.toLowerCase();
  const terms = q.split(/\s+/).filter((t) => t.length >= 2);
  if (terms.length === 0) return 0;
  const hits = terms.filter((t) => hay.includes(t)).length;
  return (hits / terms.length) * 0.35;
}

async function main() {
  loadDevVars();

  const args = process.argv.slice(2);
  const modeIdx = args.indexOf("--mode");
  const mode = modeIdx >= 0 ? args[modeIdx + 1] : "deterministic";
  const thresholdIdx = args.indexOf("--threshold");

  const threshold =
    thresholdIdx >= 0
      ? Number(args[thresholdIdx + 1])
      : mode === "bge-m3"
        ? DEFAULT_POLICY_THRESHOLD
        : DEFAULT_DETERMINISTIC_THRESHOLD;

  let embedFn: (texts: string[]) => Promise<number[][]>;
  if (mode === "bge-m3") {
    const token = process.env.WORKERS_AI_API_TOKEN;
    const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
    if (!token || !accountId) {
      console.error(
        "Missing WORKERS_AI_API_TOKEN or CLOUDFLARE_ACCOUNT_ID for --mode bge-m3."
      );
      process.exit(1);
    }
    embedFn = (texts) => embedViaWorkersAiRest(accountId, token, texts);
  } else {
    embedFn = async (texts) => deterministicEmbed(texts);
  }

  const evalPath = path.join(import.meta.dirname, "..", "evals", "retrieval.json");
  const evalData = JSON.parse(fs.readFileSync(evalPath, "utf8")) as RetrievalEvalFile;

  const indexA = await indexCompany(COMPANY_A_POLICIES, embedFn);
  const indexB = await indexCompany(COMPANY_B_POLICIES, embedFn);

  const qVectors = await embedFn(evalData.policyQuestions.map((q) => q.question));

  let answerableTotal = 0;
  let foundInTop3 = 0;
  let abstainTotal = 0;
  let correctAbstains = 0;
  let lowestMatchSim = 1;
  let highestAbstainSim = 0;

  console.log(`\n=== Retrieval Eval (mode=${mode}, threshold=${threshold}) ===\n`);

  for (let i = 0; i < evalData.policyQuestions.length; i++) {
    const q = evalData.policyQuestions[i];
    const index = q.company === "company_a" ? indexA : indexB;
    const qVec = qVectors[i];

    const ranked = index
      .map((p) => ({
        ...p,
        similarity: cosineSimilarity(qVec, p.vector),
      }))
      .sort((a, b) => b.similarity - a.similarity)
      .slice(0, 3);

    const passed = ranked.filter((r) => r.similarity >= threshold);
    const best = ranked[0];

    if (q.expected === "abstain") {
      abstainTotal++;
      highestAbstainSim = Math.max(highestAbstainSim, best.similarity);
      const ok = passed.length === 0;
      if (ok) correctAbstains++;
      console.log(
        `[${ok ? "PASS" : "FAIL"}] ${q.id} (${q.company}) expected=abstain | best=${best.similarity.toFixed(4)} (${best.documentId}:${best.line})`
      );
    } else {
      const expectedTarget = q.expected;
      answerableTotal++;
      const hit = passed.find(
        (r) =>
          r.documentId === expectedTarget.documentId &&
          r.line === expectedTarget.line
      );
      if (hit) {
        foundInTop3++;
        lowestMatchSim = Math.min(lowestMatchSim, hit.similarity);
      }
      const topSummary = ranked
        .map((r) => `${r.documentId}:${r.line}(${r.similarity.toFixed(3)})`)
        .join(", ");
      console.log(
        `[${hit ? "PASS" : "FAIL"}] ${q.id} (${q.company}) expected=${expectedTarget.documentId}:${expectedTarget.line} | top3=[${topSummary}]`
      );
    }
  }

  console.log(`\nPolicy Summary:`);
  console.log(`  Found in top 3 : ${foundInTop3}/${answerableTotal}`);
  console.log(`  Abstentions    : ${correctAbstains}/${abstainTotal}`);
  console.log(`  Lowest expected match similarity : ${lowestMatchSim.toFixed(4)}`);
  console.log(`  Highest off-topic similarity     : ${highestAbstainSim.toFixed(4)}`);

  // Compare semantic-only vs hybrid on the 3 product-code questions
  const prodVectors = await embedFn(
    SAMPLE_PRODUCTS.map((p) => `${p.name}. ${p.description}`)
  );
  const codeQueryVectors = await embedFn(
    evalData.productCodeQuestions.map((q) => q.query)
  );

  let semanticCodeHits = 0;
  let hybridCodeHits = 0;

  console.log(`\nProduct-Code Check (Semantic-Only vs Hybrid):`);
  for (let i = 0; i < evalData.productCodeQuestions.length; i++) {
    const q = evalData.productCodeQuestions[i];
    const qVec = codeQueryVectors[i];

    const semanticTop = SAMPLE_PRODUCTS.map((p, idx) => ({
      sku: p.sku,
      score: cosineSimilarity(qVec, prodVectors[idx]),
    })).sort((a, b) => b.score - a.score)[0];

    const hybridTop = SAMPLE_PRODUCTS.map((p, idx) => ({
      sku: p.sku,
      score: Math.max(
        lexicalScore(q.query, p.sku, p.name, p.description),
        cosineSimilarity(qVec, prodVectors[idx]) +
          0.25 * lexicalScore(q.query, p.sku, p.name, p.description)
      ),
    })).sort((a, b) => b.score - a.score)[0];

    if (semanticTop.sku === q.expectedSku) semanticCodeHits++;
    if (hybridTop.sku === q.expectedSku) hybridCodeHits++;

    console.log(
      `  ${q.id} "${q.query}" -> semantic-only: ${semanticTop.sku} (${semanticTop.score.toFixed(3)}) | hybrid: ${hybridTop.sku} (${hybridTop.score.toFixed(3)})`
    );
  }
  console.log(
    `  Product-code top-1: semantic-only=${semanticCodeHits}/${evalData.productCodeQuestions.length}, hybrid=${hybridCodeHits}/${evalData.productCodeQuestions.length}`
  );

  // Also check product meaning queries
  const meaningQueryVectors = await embedFn(
    evalData.productMeaningQuestions.map((q) => q.query)
  );
  let meaningHits = 0;
  console.log(`\nProduct-Meaning Check:`);
  for (let i = 0; i < evalData.productMeaningQuestions.length; i++) {
    const q = evalData.productMeaningQuestions[i];
    const qVec = meaningQueryVectors[i];
    const top = SAMPLE_PRODUCTS.map((p, idx) => ({
      sku: p.sku,
      score: cosineSimilarity(qVec, prodVectors[idx]),
    })).sort((a, b) => b.score - a.score)[0];
    const ok = top.sku === q.expectedSku;
    if (ok) meaningHits++;
    console.log(
      `  [${ok ? "PASS" : "FAIL"}] ${q.id} "${q.query}" -> ${top.sku} (${top.score.toFixed(3)})`
    );
  }

  if (
    foundInTop3 < answerableTotal ||
    correctAbstains < abstainTotal ||
    hybridCodeHits < evalData.productCodeQuestions.length ||
    meaningHits < evalData.productMeaningQuestions.length
  ) {
    console.error("\nRetrieval eval FAILED: metric dropped below required target.");
    process.exit(1);
  }

  console.log("\nRetrieval eval PASSED.");
}

main().catch((err) => {
  console.error("Retrieval eval error:", err);
  process.exit(1);
});
