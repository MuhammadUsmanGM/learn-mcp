export const EMBEDDING_MODEL = "@cf/baai/bge-m3";
export const EMBEDDING_DIMENSIONS = 1024;

/**
 * Normalizes a vector to unit L2 length so cosine distance is exact.
 */
function normalizeVector(vec: number[]): number[] {
  let normSq = 0;
  for (let i = 0; i < vec.length; i++) {
    normSq += vec[i] * vec[i];
  }
  if (normSq === 0) {
    // Avoid zero-vector NaN in cosine distance
    vec[0] = 1;
    return vec;
  }
  const invNorm = 1 / Math.sqrt(normSq);
  return vec.map((v) => v * invNorm);
}

/**
 * Validates that every returned vector has exact length 1,024 and finite numbers.
 * Fails loudly on any dimension mismatch so bad vectors never enter pgvector.
 */
export function assertEmbeddingDimensions(
  vectors: number[][],
  expectedCount: number
): number[][] {
  if (!Array.isArray(vectors) || vectors.length !== expectedCount) {
    throw new Error(
      `Embedding count mismatch: expected ${expectedCount} vector(s), got ${Array.isArray(vectors) ? vectors.length : typeof vectors}.`
    );
  }
  for (let i = 0; i < vectors.length; i++) {
    const vec = vectors[i];
    if (!Array.isArray(vec) || vec.length !== EMBEDDING_DIMENSIONS) {
      throw new Error(
        `Embedding dimension mismatch at index ${i}: expected ${EMBEDDING_DIMENSIONS}, got ${Array.isArray(vec) ? vec.length : typeof vec}.`
      );
    }
    for (let j = 0; j < vec.length; j++) {
      if (typeof vec[j] !== "number" || !Number.isFinite(vec[j])) {
        throw new Error(
          `Invalid embedding value at vector[${i}][${j}]: expected finite number.`
        );
      }
    }
  }
  return vectors;
}

/**
 * Lightweight synonym/stem map used ONLY by the deterministic offline test embedder
 * so CI and unit tests can evaluate paraphrased queries without network access.
 */
const TEST_SYNONYMS: Record<string, string[]> = {
  discount: ["discount", "markdown", "rebate", "price_cut", "off"],
  discounts: ["discount", "markdown", "rebate", "price_cut", "off"],
  rebate: ["discount", "markdown", "rebate", "price_cut", "off"],
  markdown: ["discount", "markdown", "rebate", "price_cut", "off"],
  off: ["discount", "off"],
  new: ["new", "first_time", "onboarding"],
  customer: ["customer", "buyer", "client", "account"],
  customers: ["customer", "buyer", "client", "account"],
  client: ["customer", "buyer", "client", "account"],
  buyer: ["customer", "buyer", "client", "account"],
  return: ["return", "refund", "send_back", "exchange"],
  returns: ["return", "refund", "send_back", "exchange"],
  refund: ["return", "refund", "send_back", "exchange"],
  refunds: ["return", "refund", "send_back", "exchange"],
  opened: ["opened", "unsealed", "broken_seal"],
  unsealed: ["opened", "unsealed", "broken_seal"],
  damaged: ["damaged", "broken", "defective", "spoiled"],
  defective: ["damaged", "broken", "defective", "spoiled"],
  credit: ["credit", "invoice", "payment_terms", "net_terms", "due"],
  invoice: ["credit", "invoice", "payment_terms", "net_terms", "due"],
  invoices: ["credit", "invoice", "payment_terms", "net_terms", "due"],
  payment: ["credit", "payment", "payment_terms", "due"],
  overdue: ["overdue", "late", "past_due", "unpaid"],
  late: ["overdue", "late", "past_due", "unpaid"],
  po: ["purchase_order", "po", "order"],
  purchase: ["purchase_order", "po"],
  approval: ["approval", "approve", "manager", "director", "signoff"],
  approve: ["approval", "approve", "manager", "director", "signoff"],
  manager: ["approval", "manager", "director"],
  vaccine: ["cold", "refrigerated", "vaccine", "chilled", "insulated", "perishable"],
  vaccines: ["cold", "refrigerated", "vaccine", "chilled", "insulated", "perishable"],
  cold: ["cold", "refrigerated", "vaccine", "chilled", "insulated", "perishable"],
  refrigerated: ["cold", "refrigerated", "vaccine", "chilled", "insulated"],
  perishables: ["cold", "refrigerated", "perishable", "chilled"],
  storage: ["cold", "storage", "crate", "transport"],
  rice: ["rice", "basmati", "grain"],
  basmati: ["rice", "basmati", "grain"],
  oil: ["oil", "cooking", "fry", "kitchen"],
  flour: ["flour", "wheat", "bakery", "baking"],
  baking: ["flour", "wheat", "bakery", "baking"],
  tea: ["tea", "beverage", "cafe", "drink"],
  sugar: ["sugar", "sweetener", "cane", "confectioner"],
  spice: ["spice", "masala", "biryani", "seasoning"],
  masala: ["spice", "masala", "biryani", "seasoning"],
  bulk: ["bulk", "wholesale", "volume", "large"],
  wholesale: ["bulk", "wholesale", "volume"],
  restocking: ["restocking", "fee", "charge"],
  fee: ["restocking", "fee", "charge"],
};

const STOP_WORDS = new Set([
  "a",
  "an",
  "the",
  "is",
  "are",
  "was",
  "were",
  "be",
  "to",
  "of",
  "in",
  "for",
  "on",
  "with",
  "at",
  "by",
  "from",
  "as",
  "or",
  "and",
  "if",
  "it",
  "its",
  "this",
  "that",
  "we",
  "our",
  "my",
  "i",
  "you",
  "they",
  "can",
  "do",
  "does",
  "what",
  "when",
  "how",
  "who",
  "anything",
  "something",
  "about",
  "there",
  "have",
  "has",
  "get",
  "give",
  "sell",
]);

function hashFnv1a(str: string, seed: number): number {
  let h = seed >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

/**
 * Deterministic 1,024-dimensional test embedder for unit tests and CI.
 * Needs zero network calls and zero Cloudflare login, while mapping semantically
 * related policy/product terms to nearby unit vectors in 1,024-dim space.
 */
export function deterministicEmbed(texts: string[]): number[][] {
  const vectors = texts.map((text) => {
    const vec = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
    const cleaned = text.toLowerCase().replace(/[^a-z0-9%\-\s]/g, " ");
    const rawTokens = cleaned.split(/\s+/).filter(Boolean);

    const features: Array<{ key: string; weight: number }> = [];

    for (const raw of rawTokens) {
      if (STOP_WORDS.has(raw)) continue;
      // Exact token
      features.push({ key: `tok:${raw}`, weight: 1.0 });

      // Canonical semantic concepts
      const syns = TEST_SYNONYMS[raw];
      if (syns) {
        for (const syn of syns) {
          features.push({ key: `syn:${syn}`, weight: 1.6 });
        }
      }

      // Simple stem for plurals / -ing / -ed
      if (raw.length > 4) {
        const stem = raw.replace(/(ing|ed|es|s)$/, "");
        if (stem.length >= 3 && stem !== raw) {
          features.push({ key: `stem:${stem}`, weight: 0.7 });
          const stemSyns = TEST_SYNONYMS[stem];
          if (stemSyns) {
            for (const syn of stemSyns) {
              features.push({ key: `syn:${syn}`, weight: 1.4 });
            }
          }
        }
      }

      // Character trigrams (light weight) for morphological similarity
      if (raw.length >= 4 && !raw.startsWith("sku-")) {
        for (let i = 0; i <= raw.length - 3; i++) {
          features.push({ key: `tri:${raw.slice(i, i + 3)}`, weight: 0.15 });
        }
      }
    }

    // Multi-word phrase concepts
    if (cleaned.includes("purchase order")) {
      features.push({ key: "syn:purchase_order", weight: 2.0 });
    }
    if (cleaned.includes("cold storage") || cleaned.includes("cold-chain") || cleaned.includes("cold chain")) {
      features.push({ key: "syn:cold", weight: 2.2 });
      features.push({ key: "syn:refrigerated", weight: 2.0 });
    }
    if (cleaned.includes("net 30") || cleaned.includes("net 45") || cleaned.includes("net 60")) {
      features.push({ key: "syn:net_terms", weight: 1.8 });
    }

    for (const { key, weight } of features) {
      const idx1 = hashFnv1a(key, 0x811c9dc5) % EMBEDDING_DIMENSIONS;
      const sign1 = (hashFnv1a(key, 0x9e3779b1) & 1) === 0 ? 1 : -1;
      const idx2 = hashFnv1a(key, 0x85ebca6b) % EMBEDDING_DIMENSIONS;
      const sign2 = (hashFnv1a(key, 0xc2b2ae35) & 1) === 0 ? 1 : -1;

      vec[idx1] += sign1 * weight;
      vec[idx2] += sign2 * (weight * 0.5);
    }

    return normalizeVector(vec);
  });

  return assertEmbeddingDimensions(vectors, texts.length);
}

/**
 * Cosine similarity between two unit-normalized vectors (1.0 = identical, 0 = orthogonal).
 */
export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length) {
    throw new Error(`Vector length mismatch: ${a.length} vs ${b.length}`);
  }
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  if (denom === 0) return 0;
  return dot / denom;
}

/**
 * Formats a validated 1,024-dim vector as a pgvector text literal: "[0.123,...]".
 */
export function toPgVector(vector: number[]): string {
  assertEmbeddingDimensions([vector], 1);
  return `[${vector.map((n) => Number(n.toFixed(6))).join(",")}]`;
}

export interface EmbedEnv {
  AI?: Ai;
  EMBEDDER_MODE?: string;
}

/**
 * Embeds one or more texts using @cf/baai/bge-m3 (1,024 dimensions) via the
 * Worker's AI binding, or the deterministic test embedder when EMBEDDER_MODE
 * is set to "deterministic" (used in unit tests and CI).
 *
 * Always fails loudly unless every returned vector has exact length 1,024.
 */
export async function embed(env: EmbedEnv, texts: string[]): Promise<number[][]> {
  if (texts.length === 0) {
    return [];
  }

  if (env.EMBEDDER_MODE === "deterministic") {
    return deterministicEmbed(texts);
  }

  if (!env.AI) {
    throw new Error(
      "Workers AI binding (AI) is not configured and EMBEDDER_MODE is not set to 'deterministic'."
    );
  }

  const response = (await env.AI.run(EMBEDDING_MODEL, {
    text: texts,
  })) as { data?: number[][] };

  if (!response || !Array.isArray(response.data)) {
    throw new Error(
      `Workers AI (${EMBEDDING_MODEL}) returned an unexpected response without a data array.`
    );
  }

  return assertEmbeddingDimensions(response.data, texts.length);
}
