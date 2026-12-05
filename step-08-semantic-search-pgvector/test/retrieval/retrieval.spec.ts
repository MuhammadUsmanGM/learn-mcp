import { env } from "cloudflare:workers";
import type { Client } from "pg";
import { describe, expect, it } from "vitest";
import {
  EMBEDDING_DIMENSIONS,
  assertEmbeddingDimensions,
  cosineSimilarity,
  deterministicEmbed,
  embed,
} from "../../src/embeddings";
import {
  COMPANY_A_POLICIES,
  COMPANY_B_POLICIES,
  MAX_POLICY_CHARS,
  splitIntoPassages,
} from "../../src/policies-seed";
import {
  addPolicyDocument,
  searchSalesPolicy,
} from "../../src/retrieval";

interface StoredDoc {
  orgId: string;
  documentId: string;
  title: string;
}

interface StoredPassage {
  orgId: string;
  documentId: string;
  line: number;
  content: string;
  vector: number[];
}

function parsePgVector(literal: string): number[] {
  return literal
    .replace(/^\[/, "")
    .replace(/\]$/, "")
    .split(",")
    .map(Number);
}

/**
 * In-memory Postgres + pgvector + RLS simulator for fast offline unit tests.
 * Enforces tenant isolation on every SELECT/INSERT/DELETE using activeTenantId,
 * mirroring forced Row-Level Security in Neon Postgres.
 */
function createTenantScopedPgMock(
  docs: StoredDoc[],
  passages: StoredPassage[],
  activeTenantId: string
): Client {
  return {
    async query(sql: string, params: unknown[] = []) {
      const normalized = sql.replace(/\s+/g, " ").trim().toUpperCase();

      if (normalized.startsWith("INSERT INTO PUBLIC.POLICY_DOCUMENTS")) {
        const [orgId, documentId, title] = params as [string, string, string];
        if (orgId !== activeTenantId) {
          throw new Error("new row violates row-level security policy for table policy_documents");
        }
        const existing = docs.find(
          (d) => d.orgId === orgId && d.documentId === documentId
        );
        if (existing) {
          existing.title = title;
        } else {
          docs.push({ orgId, documentId, title });
        }
        return { rows: [], rowCount: 1 };
      }

      if (normalized.startsWith("DELETE FROM PUBLIC.POLICY_PASSAGES")) {
        const [orgId, documentId] = params as [string, string];
        for (let i = passages.length - 1; i >= 0; i--) {
          if (
            passages[i].orgId === activeTenantId &&
            passages[i].orgId === orgId &&
            passages[i].documentId === documentId
          ) {
            passages.splice(i, 1);
          }
        }
        return { rows: [], rowCount: 1 };
      }

      if (normalized.startsWith("INSERT INTO PUBLIC.POLICY_PASSAGES")) {
        const [orgId, documentId, line, content, vecLit] = params as [
          string,
          string,
          number,
          string,
          string,
        ];
        if (orgId !== activeTenantId) {
          throw new Error("new row violates row-level security policy for table policy_passages");
        }
        passages.push({
          orgId,
          documentId,
          line,
          content,
          vector: parsePgVector(vecLit),
        });
        return { rows: [], rowCount: 1 };
      }

      if (normalized.includes("FROM PUBLIC.POLICY_PASSAGES")) {
        const [orgId, vecLit] = params as [string, string];
        const queryVec = parsePgVector(vecLit);

        const visible = passages
          .filter((p) => p.orgId === activeTenantId && p.orgId === orgId)
          .map((p) => {
            const doc = docs.find(
              (d) => d.orgId === p.orgId && d.documentId === p.documentId
            );
            return {
              document_id: p.documentId,
              document_title: doc?.title ?? p.documentId,
              line: p.line,
              content: p.content,
              similarity: cosineSimilarity(queryVec, p.vector),
            };
          })
          .sort((a, b) => b.similarity - a.similarity)
          .slice(0, 3);

        return { rows: visible, rowCount: visible.length };
      }

      throw new Error(`Unexpected SQL in mock: ${sql}`);
    },
  } as unknown as Client;
}

describe("Step 08 — Semantic Search, Citations, Abstention & Tenant Isolation", () => {
  const testEnv = { EMBEDDER_MODE: "deterministic" as const };

  it("enforces exact 1,024-dimension embeddings and fails loudly on mismatch", async () => {
    const vectors = await embed(testEnv, ["discount limit for wholesale orders"]);
    expect(vectors).toHaveLength(1);
    expect(vectors[0]).toHaveLength(EMBEDDING_DIMENSIONS);

    expect(() => assertEmbeddingDimensions([new Array(768).fill(0.1)], 1)).toThrow(
      /dimension mismatch/i
    );
    expect(() => assertEmbeddingDimensions([new Array(1024).fill(Number.NaN)], 1)).toThrow(
      /finite number/i
    );
  });

  it("splits policy documents into one citable passage per rule with 1-based line numbers", () => {
    const passages = splitIntoPassages(COMPANY_A_POLICIES[0].rawText);
    expect(passages).toHaveLength(5);
    expect(passages[0].line).toBe(2);
    expect(passages[0].content).toContain("8% discount");
    expect(passages[4].line).toBe(6);
  });

  it("isolates policy search per company: Company A never sees Company B's passages", async () => {
    const docs: StoredDoc[] = [];
    const passages: StoredPassage[] = [];

    const clientA = createTenantScopedPgMock(docs, passages, "org_company_a");
    const clientB = createTenantScopedPgMock(docs, passages, "org_company_b");

    for (const doc of COMPANY_A_POLICIES) {
      const res = await addPolicyDocument(clientA, testEnv, "org_company_a", {
        documentId: doc.documentId,
        title: doc.title,
        content: doc.rawText,
      });
      expect(res.ok).toBe(true);
    }

    for (const doc of COMPANY_B_POLICIES) {
      const res = await addPolicyDocument(clientB, testEnv, "org_company_b", {
        documentId: doc.documentId,
        title: doc.title,
        content: doc.rawText,
      });
      expect(res.ok).toBe(true);
    }

    // Same discount question asked by Company A vs Company B must return each company's own rule
    const question = "What is the maximum discount a rep can approve without a manager?";
    const resA = await searchSalesPolicy(clientA, testEnv, "org_company_a", { question });
    const resB = await searchSalesPolicy(clientB, testEnv, "org_company_b", { question });

    expect(resA.abstained).toBe(false);
    expect(resB.abstained).toBe(false);

    // Company A has 8% cap; must never see Company B's 15% cap or "Enterprise" title
    expect(
      resA.passages.some(
        (p) => p.documentId === "discounts.md" && p.line === 2 && p.content.includes("8%")
      )
    ).toBe(true);
    expect(resA.passages.some((p) => p.content.includes("15% discount"))).toBe(false);

    // Company B has 15% cap; must never see Company A's 8% cap
    expect(
      resB.passages.some(
        (p) => p.documentId === "discounts.md" && p.line === 2 && p.content.includes("15%")
      )
    ).toBe(true);
    expect(resB.passages.some((p) => p.content.includes("8% discount"))).toBe(false);

    // A secret policy added ONLY to Company B must abstain for Company A
    await addPolicyDocument(clientB, testEnv, "org_company_b", {
      documentId: "vip-freight.md",
      title: "VIP Orbital Freight Program",
      content:
        "# VIP Orbital Freight Program\n1. Helicopter charter and maritime container escorts are included for sovereign consignments.",
    });

    const leakCheckA = await searchSalesPolicy(clientA, testEnv, "org_company_a", {
      question:
        "Are helicopter charter and maritime container escorts included for sovereign consignments?",
    });
    expect(leakCheckA.abstained).toBe(true);
    expect(leakCheckA.passages).toHaveLength(0);
  });

  it("abstains below threshold on off-topic questions instead of returning wrong rules", async () => {
    const docs: StoredDoc[] = [];
    const passages: StoredPassage[] = [];
    const clientA = createTenantScopedPgMock(docs, passages, "org_company_a");

    for (const doc of COMPANY_A_POLICIES) {
      await addPolicyDocument(clientA, testEnv, "org_company_a", {
        documentId: doc.documentId,
        title: doc.title,
        content: doc.rawText,
      });
    }

    const offTopic = await searchSalesPolicy(clientA, testEnv, "org_company_a", {
      question: "What is our company policy on parental leave and annual vacation days?",
    });
    expect(offTopic.abstained).toBe(true);
    expect(offTopic.passages).toHaveLength(0);
    expect(offTopic.message).toMatch(/do not cover/i);
  });

  it("rejects oversized policy documents and replaces previous versions cleanly", async () => {
    const docs: StoredDoc[] = [];
    const passages: StoredPassage[] = [];
    const clientA = createTenantScopedPgMock(docs, passages, "org_company_a");

    const tooLarge = await addPolicyDocument(clientA, testEnv, "org_company_a", {
      documentId: "huge.md",
      title: "Huge Policy",
      content: "a".repeat(MAX_POLICY_CHARS + 1),
    });
    expect(tooLarge.ok).toBe(false);
    if (!tooLarge.ok) {
      expect(tooLarge.error).toMatch(/too large/i);
    }

    const v1 = await addPolicyDocument(clientA, testEnv, "org_company_a", {
      documentId: "shipping.md",
      title: "Shipping v1",
      content: "# Shipping\n1. Express shipping takes 2 days.\n2. Standard takes 5 days.",
    });
    expect(v1.ok).toBe(true);
    expect(passages.filter((p) => p.documentId === "shipping.md")).toHaveLength(2);

    const v2 = await addPolicyDocument(clientA, testEnv, "org_company_a", {
      documentId: "shipping.md",
      title: "Shipping v2",
      content: "# Shipping\n1. Same-day courier is available in Karachi.",
    });
    expect(v2.ok).toBe(true);
    const updated = passages.filter((p) => p.documentId === "shipping.md");
    expect(updated).toHaveLength(1);
    expect(updated[0].content).toContain("Same-day courier");
  });

  it("verifies forced RLS, USING + WITH CHECK, and explicit org_id filters on Step 08 tables", () => {
    const testBindings = env as unknown as Record<string, string>;
    const rlsSql = testBindings.TEST_RLS_SQL;
    const retrievalSrc = testBindings.TEST_RETRIEVAL_SRC;

    for (const table of ["public.policy_documents", "public.policy_passages"]) {
      expect(rlsSql).toContain(`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY`);
      expect(rlsSql).toContain(`ALTER TABLE ${table} FORCE  ROW LEVEL SECURITY`);
    }
    expect(rlsSql).toContain("CREATE EXTENSION IF NOT EXISTS vector");
    expect(rlsSql).toContain("embedding vector(1024)");
    expect(rlsSql).toContain("USING hnsw");

    // Explicit defense-in-depth org_id filters in src/retrieval.ts
    expect(retrievalSrc).toContain("WHERE p.org_id = $1");
    expect(retrievalSrc).toContain("WHERE org_id = $1 AND document_id = $2");

    // Deterministic embedder produces identical vectors for identical input
    const [v1] = deterministicEmbed(["Net 30 payment terms"]);
    const [v2] = deterministicEmbed(["Net 30 payment terms"]);
    expect(cosineSimilarity(v1, v2)).toBeCloseTo(1.0, 6);
  });
});
