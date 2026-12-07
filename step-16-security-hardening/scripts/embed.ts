import fs from "node:fs";
import path from "node:path";
import {
  EMBEDDING_MODEL,
  assertEmbeddingDimensions,
  deterministicEmbed,
  toPgVector,
} from "../src/embeddings";
import {
  COMPANY_A_POLICIES,
  COMPANY_B_POLICIES,
  SAMPLE_PRODUCTS,
  type SeedPolicyDocument,
  splitIntoPassages,
} from "../src/policies-seed";
import { connectScriptClient, loadDevVars } from "./pg-connect";

function sqlEscape(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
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
    errors?: Array<{ message?: string }>;
  };

  if (!json.success || !json.result?.data) {
    throw new Error(
      `Workers AI returned unsuccessful payload: ${JSON.stringify(json.errors ?? json)}`
    );
  }

  return assertEmbeddingDimensions(json.result.data, texts.length);
}

interface EmbeddedCompanyData {
  orgId: string;
  policies: Array<{
    documentId: string;
    title: string;
    passages: Array<{ line: number; content: string; vectorLiteral: string }>;
  }>;
  products: Array<{ sku: string; vectorLiteral: string }>;
}

async function buildEmbeddedData(
  orgId: string,
  docs: SeedPolicyDocument[],
  embedFn: (texts: string[]) => Promise<number[][]>
): Promise<EmbeddedCompanyData> {
  const policies: EmbeddedCompanyData["policies"] = [];

  for (const doc of docs) {
    const passages = splitIntoPassages(doc.rawText);
    const vectors = await embedFn(passages.map((p) => p.content));
    policies.push({
      documentId: doc.documentId,
      title: doc.title,
      passages: passages.map((p, idx) => ({
        line: p.line,
        content: p.content,
        vectorLiteral: toPgVector(vectors[idx]),
      })),
    });
  }

  const productVectors = await embedFn(
    SAMPLE_PRODUCTS.map((p) => `${p.name}. ${p.description}`)
  );

  return {
    orgId,
    policies,
    products: SAMPLE_PRODUCTS.map((p, idx) => ({
      sku: p.sku,
      vectorLiteral: toPgVector(productVectors[idx]),
    })),
  };
}

function generateSqlForCompany(data: EmbeddedCompanyData): string {
  const lines: string[] = [
    `-- Seed policy passages and product embeddings for org ${data.orgId}`,
    `BEGIN;`,
    `SELECT set_config('app.tenant_id', ${sqlEscape(data.orgId)}, true);`,
    ``,
  ];

  for (const doc of data.policies) {
    lines.push(
      `INSERT INTO public.policy_documents (org_id, document_id, title, updated_at)`,
      `VALUES (${sqlEscape(data.orgId)}, ${sqlEscape(doc.documentId)}, ${sqlEscape(doc.title)}, NOW())`,
      `ON CONFLICT (org_id, document_id) DO UPDATE SET title = EXCLUDED.title, updated_at = NOW();`,
      `DELETE FROM public.policy_passages WHERE org_id = ${sqlEscape(data.orgId)} AND document_id = ${sqlEscape(doc.documentId)};`
    );

    for (const p of doc.passages) {
      lines.push(
        `INSERT INTO public.policy_passages (org_id, document_id, line, content, embedding)`,
        `VALUES (${sqlEscape(data.orgId)}, ${sqlEscape(doc.documentId)}, ${p.line}, ${sqlEscape(p.content)}, ${sqlEscape(p.vectorLiteral)}::vector);`
      );
    }
    lines.push(``);
  }

  for (const prod of data.products) {
    lines.push(
      `UPDATE public.products`,
      `SET description_embedding = ${sqlEscape(prod.vectorLiteral)}::vector`,
      `WHERE org_id = ${sqlEscape(data.orgId)} AND sku = ${sqlEscape(prod.sku)};`
    );
  }

  lines.push(`COMMIT;`);
  return lines.join("\n");
}

async function applyToDatabase(
  connectionString: string,
  data: EmbeddedCompanyData
): Promise<void> {
  const client = await connectScriptClient(connectionString);
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [
      data.orgId,
    ]);

    for (const doc of data.policies) {
      await client.query(
        `INSERT INTO public.policy_documents (org_id, document_id, title, updated_at)
         VALUES ($1, $2, $3, NOW())
         ON CONFLICT (org_id, document_id) DO UPDATE SET title = EXCLUDED.title, updated_at = NOW()`,
        [data.orgId, doc.documentId, doc.title]
      );
      await client.query(
        `DELETE FROM public.policy_passages WHERE org_id = $1 AND document_id = $2`,
        [data.orgId, doc.documentId]
      );
      for (const p of doc.passages) {
        await client.query(
          `INSERT INTO public.policy_passages (org_id, document_id, line, content, embedding)
           VALUES ($1, $2, $3, $4, $5::vector)`,
          [data.orgId, doc.documentId, p.line, p.content, p.vectorLiteral]
        );
      }
    }

    for (const prod of data.products) {
      await client.query(
        `UPDATE public.products
         SET description_embedding = $1::vector
         WHERE org_id = $2 AND sku = $3`,
        [prod.vectorLiteral, data.orgId, prod.sku]
      );
    }

    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    await client.end();
  }
}

async function main() {
  loadDevVars();

  const args = process.argv.slice(2);
  const useTestEmbedder = args.includes("--test-embedder");
  const sqlOutIdx = args.indexOf("--sql-out");
  const sqlOutDir = sqlOutIdx >= 0 ? args[sqlOutIdx + 1] : undefined;

  const orgA = process.env.SEED_ORG_A_ID ?? "org_141c6ec930e9";
  const orgB = process.env.SEED_ORG_B_ID ?? "org_cecb8f981f90";

  let embedFn: (texts: string[]) => Promise<number[][]>;
  if (useTestEmbedder) {
    console.log("Using deterministic offline test embedder (1,024 dims).");
    embedFn = async (texts) => deterministicEmbed(texts);
  } else {
    const token = process.env.WORKERS_AI_API_TOKEN;
    const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
    if (!token || !accountId) {
      console.error(
        "Missing WORKERS_AI_API_TOKEN or CLOUDFLARE_ACCOUNT_ID in .dev.vars or environment.\n" +
          "Note: Name the token WORKERS_AI_API_TOKEN (never CLOUDFLARE_API_TOKEN) so Wrangler deploys are unaffected.\n" +
          "Or pass --test-embedder for offline deterministic testing."
      );
      process.exit(1);
    }
    console.log(`Embedding with Workers AI model ${EMBEDDING_MODEL} (1,024 dims)...`);
    embedFn = (texts) => embedViaWorkersAiRest(accountId, token, texts);
  }

  const companyA = await buildEmbeddedData(orgA, COMPANY_A_POLICIES, embedFn);
  const companyB = await buildEmbeddedData(orgB, COMPANY_B_POLICIES, embedFn);

  if (sqlOutDir) {
    fs.mkdirSync(sqlOutDir, { recursive: true });
    const fileA = path.join(sqlOutDir, `seed-${orgA}.sql`);
    const fileB = path.join(sqlOutDir, `seed-${orgB}.sql`);
    fs.writeFileSync(fileA, generateSqlForCompany(companyA), "utf8");
    fs.writeFileSync(fileB, generateSqlForCompany(companyB), "utf8");
    console.log(`Wrote Neon Console SQL files:\n  - ${fileA}\n  - ${fileB}`);
    return;
  }

  const sharedUrl = process.env.DATABASE_URL;
  if (!sharedUrl) {
    console.error(
      "Missing DATABASE_URL. Set DATABASE_URL in .dev.vars or pass --sql-out ./tmp-sql to generate SQL for Neon Console."
    );
    process.exit(1);
  }

  console.log(`Loading Company A (${orgA}) policies & product embeddings into DATABASE_URL...`);
  await applyToDatabase(sharedUrl, companyA);

  const dedicatedUrl = process.env.DEDICATED_DATABASE_URL ?? sharedUrl;
  console.log(
    `Loading Company B (${orgB}) policies & product embeddings into ${
      process.env.DEDICATED_DATABASE_URL ? "DEDICATED_DATABASE_URL" : "DATABASE_URL"
    }...`
  );
  await applyToDatabase(dedicatedUrl, companyB);

  console.log("Done: embedded and loaded policies and product descriptions for both companies.");
}

main().catch((err) => {
  console.error("Embed script failed:", err);
  process.exit(1);
});
