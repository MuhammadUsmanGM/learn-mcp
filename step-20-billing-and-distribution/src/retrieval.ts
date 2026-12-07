import type { Client } from "pg";
import { z } from "zod";
import { type EmbedEnv, embed, toPgVector } from "./embeddings";
import {
  MAX_POLICY_CHARS,
  MAX_POLICY_PASSAGES,
  splitIntoPassages,
} from "./policies-seed";

export const DEFAULT_POLICY_THRESHOLD = 0.5;
export const DEFAULT_DETERMINISTIC_THRESHOLD = 0.25;
export const DEFAULT_PRODUCT_THRESHOLD = 0.4;
export const DEFAULT_DETERMINISTIC_PRODUCT_THRESHOLD = 0.2;

export function resolvePolicyThreshold(
  env: EmbedEnv & { POLICY_SIMILARITY_THRESHOLD?: string }
): number {
  if (env.POLICY_SIMILARITY_THRESHOLD) {
    const parsed = Number(env.POLICY_SIMILARITY_THRESHOLD);
    if (Number.isFinite(parsed) && parsed > 0 && parsed < 1) {
      return parsed;
    }
  }
  return env.EMBEDDER_MODE === "deterministic"
    ? DEFAULT_DETERMINISTIC_THRESHOLD
    : DEFAULT_POLICY_THRESHOLD;
}

export function resolveProductThreshold(env: EmbedEnv): number {
  return env.EMBEDDER_MODE === "deterministic"
    ? DEFAULT_DETERMINISTIC_PRODUCT_THRESHOLD
    : DEFAULT_PRODUCT_THRESHOLD;
}

export const SearchSalesPolicyInputSchema = z.object({
  question: z
    .string()
    .trim()
    .min(3, "Question must be at least 3 characters.")
    .max(500, "Question must be 500 characters or fewer.")
    .describe(
      "Natural-language question about the company's sales policies (discounts, returns, credit terms, etc.)."
    ),
});

export const FindProductsInputSchema = z.object({
  searchText: z
    .string()
    .trim()
    .min(2, "Search text must be at least 2 characters.")
    .max(300, "Search text must be 300 characters or fewer.")
    .describe(
      "Product search by meaning (e.g. 'something for keeping vaccines cold') or exact SKU code (e.g. 'SKU-RICE-25')."
    ),
  limit: z
    .number()
    .int()
    .min(1)
    .max(10)
    .default(5)
    .describe("Maximum number of matching products to return (1-10, default 5)."),
});

export const AddPolicyDocumentInputSchema = z.object({
  documentId: z
    .string()
    .trim()
    .min(2)
    .max(80)
    .regex(
      /^[a-z0-9][a-z0-9._-]*$/,
      "documentId must be lowercase letters, numbers, dots, underscores, or hyphens (e.g. 'discounts.md')."
    )
    .describe("Document identifier (e.g. 'discounts.md', 'shipping.md')."),
  title: z
    .string()
    .trim()
    .min(2)
    .max(160)
    .describe("Human-readable title for the policy document."),
  content: z
    .string()
    .trim()
    .min(10, "Policy document content is too short.")
    .describe(
      "Policy text with one numbered rule per line. Markdown # headings are ignored; each non-empty rule line becomes one citable passage."
    ),
});

export interface CitedPassage {
  documentId: string;
  documentTitle: string;
  line: number;
  content: string;
  similarity: number;
}

export interface SearchSalesPolicyResult {
  abstained: boolean;
  threshold: number;
  bestSimilarity: number;
  passages: CitedPassage[];
  message: string;
}

export interface ProductMatch {
  productId: string;
  sku: string;
  name: string;
  category: string;
  catalogPricePkr: number;
  description: string;
  similarity: number;
  matchType: "exact_sku" | "hybrid" | "semantic" | "keyword";
}

export interface FindProductsResult {
  abstained: boolean;
  threshold: number;
  products: ProductMatch[];
  message: string;
}

export interface AddPolicyDocumentResult {
  ok: true;
  documentId: string;
  title: string;
  passageCount: number;
  lines: number[];
}

export interface AddPolicyDocumentError {
  ok: false;
  error: string;
}

/**
 * Searches the signed-in company's policy passages by cosine similarity in pgvector.
 * Must run inside forTenant(env, ctx, ...) so forced RLS + app.tenant_id are active.
 */
export async function searchSalesPolicy(
  client: Client,
  env: EmbedEnv & { POLICY_SIMILARITY_THRESHOLD?: string },
  orgId: string,
  input: z.infer<typeof SearchSalesPolicyInputSchema>
): Promise<SearchSalesPolicyResult> {
  const threshold = resolvePolicyThreshold(env);
  const [queryVector] = await embed(env, [input.question]);
  const vectorLiteral = toPgVector(queryVector);

  const res = await client.query<{
    document_id: string;
    document_title: string;
    line: number;
    content: string;
    similarity: number;
  }>(
    `SELECT
       p.document_id,
       d.title AS document_title,
       p.line,
       p.content,
       (1 - (p.embedding <=> $2::vector))::float8 AS similarity
     FROM public.policy_passages p
     JOIN public.policy_documents d
       ON d.org_id = p.org_id AND d.document_id = p.document_id
     WHERE p.org_id = $1
     ORDER BY p.embedding <=> $2::vector ASC
     LIMIT 3`,
    [orgId, vectorLiteral]
  );

  const bestSimilarity =
    res.rows.length > 0 ? Number(res.rows[0].similarity.toFixed(4)) : 0;

  const matching: CitedPassage[] = res.rows
    .filter((row) => row.similarity >= threshold)
    .map((row) => ({
      documentId: row.document_id,
      documentTitle: row.document_title,
      line: row.line,
      content: row.content,
      similarity: Number(row.similarity.toFixed(4)),
    }));

  if (matching.length === 0) {
    return {
      abstained: true,
      threshold,
      bestSimilarity,
      passages: [],
      message:
        "No company policy passage matched closely enough to answer this question. Tell the user plainly that the company's policies do not cover this topic and they should check with their manager.",
    };
  }

  return {
    abstained: false,
    threshold,
    bestSimilarity,
    passages: matching,
    message:
      "Answer strictly from the returned passages and cite every rule you use with its documentId and line number (e.g. discounts.md, line 2).",
  };
}

/**
 * Finds products for the signed-in company by combining pgvector semantic similarity
 * on product descriptions with exact SKU and PostgreSQL full-text matching (hybrid search).
 */
export async function findProducts(
  client: Client,
  env: EmbedEnv,
  orgId: string,
  input: z.infer<typeof FindProductsInputSchema>
): Promise<FindProductsResult> {
  const threshold = resolveProductThreshold(env);
  const [queryVector] = await embed(env, [input.searchText]);
  const vectorLiteral = toPgVector(queryVector);
  const trimmedQuery = input.searchText.trim();

  const res = await client.query<{
    id: string;
    sku: string;
    name: string;
    category_name: string;
    catalog_price_pkr: string;
    description: string;
    semantic_similarity: number;
    sku_score: number;
    fts_score: number;
    combined_score: number;
  }>(
    `SELECT
       p.id,
       p.sku,
       p.name,
       c.name AS category_name,
       p.catalog_price_pkr,
       COALESCE(p.description, p.name) AS description,
       CASE
         WHEN p.description_embedding IS NOT NULL
           THEN (1 - (p.description_embedding <=> $2::vector))::float8
         ELSE 0::float8
       END AS semantic_similarity,
       CASE
         WHEN LOWER(p.sku) = LOWER($3) THEN 1.0::float8
         WHEN LOWER(p.sku) LIKE '%' || LOWER($3) || '%' THEN 0.85::float8
         ELSE 0::float8
       END AS sku_score,
       LEAST(
         1.0::float8,
         ts_rank_cd(
           to_tsvector(
             'english',
             COALESCE(p.sku, '') || ' ' || COALESCE(p.name, '') || ' ' || COALESCE(p.description, '')
           ),
           plainto_tsquery('english', $3)
         )::float8
       ) AS fts_score,
       GREATEST(
         CASE
           WHEN LOWER(p.sku) = LOWER($3) THEN 1.0::float8
           WHEN LOWER(p.sku) LIKE '%' || LOWER($3) || '%' THEN 0.85::float8
           ELSE 0::float8
         END,
         CASE
           WHEN p.description_embedding IS NOT NULL
             THEN (1 - (p.description_embedding <=> $2::vector))::float8
           ELSE 0::float8
         END
         + 0.25 * LEAST(
           1.0::float8,
           ts_rank_cd(
             to_tsvector(
               'english',
               COALESCE(p.sku, '') || ' ' || COALESCE(p.name, '') || ' ' || COALESCE(p.description, '')
             ),
             plainto_tsquery('english', $3)
           )::float8
         )
       ) AS combined_score
     FROM public.products p
     JOIN public.categories c
       ON c.org_id = p.org_id AND c.id = p.category_id
     WHERE p.org_id = $1
       AND p.active = TRUE
     ORDER BY combined_score DESC, p.sku ASC
     LIMIT $4`,
    [orgId, vectorLiteral, trimmedQuery, input.limit]
  );

  const products: ProductMatch[] = res.rows
    .filter(
      (row) =>
        row.sku_score > 0 ||
        row.fts_score > 0.05 ||
        row.semantic_similarity >= threshold
    )
    .map((row) => {
      let matchType: ProductMatch["matchType"] = "semantic";
      if (row.sku_score >= 0.85) {
        matchType = "exact_sku";
      } else if (row.fts_score > 0.05 && row.semantic_similarity >= threshold) {
        matchType = "hybrid";
      } else if (row.fts_score > 0.05 && row.semantic_similarity < threshold) {
        matchType = "keyword";
      }

      return {
        productId: row.id,
        sku: row.sku,
        name: row.name,
        category: row.category_name,
        catalogPricePkr: Number(row.catalog_price_pkr),
        description: row.description,
        similarity: Number(Math.min(1, row.combined_score).toFixed(4)),
        matchType,
      };
    });

  if (products.length === 0) {
    return {
      abstained: true,
      threshold,
      products: [],
      message:
        "No products in your company's catalog matched closely enough. Tell the user plainly that no matching product was found.",
    };
  }

  return {
    abstained: false,
    threshold,
    products,
    message:
      "Cite the product SKU, name, and description from these catalog matches.",
  };
}

/**
 * Splits a policy document into one passage per rule, embeds all passages through
 * the Worker's AI binding (@cf/baai/bge-m3), and replaces the previous version of
 * that document for the signed-in company inside one transaction.
 */
export async function addPolicyDocument(
  client: Client,
  env: EmbedEnv,
  orgId: string,
  input: z.infer<typeof AddPolicyDocumentInputSchema>
): Promise<AddPolicyDocumentResult | AddPolicyDocumentError> {
  if (input.content.length > MAX_POLICY_CHARS) {
    return {
      ok: false,
      error: `Policy document is too large (${input.content.length} chars). Maximum allowed size is ${MAX_POLICY_CHARS} characters.`,
    };
  }

  const passages = splitIntoPassages(input.content);
  if (passages.length === 0) {
    return {
      ok: false,
      error:
        "No policy rules found in document content. Provide at least one non-heading line.",
    };
  }

  if (passages.length > MAX_POLICY_PASSAGES) {
    return {
      ok: false,
      error: `Policy document has too many passages (${passages.length}). Maximum allowed is ${MAX_POLICY_PASSAGES} rules per document.`,
    };
  }

  const vectors = await embed(
    env,
    passages.map((p) => p.content)
  );

  await client.query(
    `INSERT INTO public.policy_documents (org_id, document_id, title, updated_at)
     VALUES ($1, $2, $3, NOW())
     ON CONFLICT (org_id, document_id)
     DO UPDATE SET title = EXCLUDED.title, updated_at = NOW()`,
    [orgId, input.documentId, input.title]
  );

  await client.query(
    `DELETE FROM public.policy_passages
     WHERE org_id = $1 AND document_id = $2`,
    [orgId, input.documentId]
  );

  for (let i = 0; i < passages.length; i++) {
    const passage = passages[i];
    const vectorLiteral = toPgVector(vectors[i]);
    await client.query(
      `INSERT INTO public.policy_passages (org_id, document_id, line, content, embedding)
       VALUES ($1, $2, $3, $4, $5::vector)`,
      [orgId, input.documentId, passage.line, passage.content, vectorLiteral]
    );
  }

  return {
    ok: true,
    documentId: input.documentId,
    title: input.title,
    passageCount: passages.length,
    lines: passages.map((p) => p.line),
  };
}
