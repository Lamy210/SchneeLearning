import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import type { CorpusDocument, EvalCase } from "../../src/eval/dataset.js";
import { compareDenseArms } from "../../src/eval/dense-comparison.js";
import { migrate } from "../../src/memory/local/db.js";
import {
  chunkText,
  type EmbeddingModel,
  EmbeddingUnavailableError,
  e5Input,
  estimateTokens,
  l2Normalize,
  TransformersEmbeddingModel,
  type TransformersLike,
} from "../../src/retrieval/dense/model.js";
import {
  denseIndexBytes,
  indexDocumentVectors,
  invalidateStaleVectors,
  scanDenseVectors,
  staleVectorDocumentIds,
  vectorFromBlob,
  vectorToBlob,
} from "../../src/retrieval/dense/store.js";
import { SearchEngine } from "../../src/retrieval/engine.js";
import { SearchService } from "../../src/retrieval/service.js";

const SCOPE = "org-a__repo-a";
const NOW = "2026-12-19T00:00:00.000Z";

function database(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  return db;
}

/** Deterministic fake: each concept has one dimension shared by its languages. */
const CONCEPTS: readonly (readonly string[])[] = [
  ["cache", "キャッシュ"],
  ["auth", "認証"],
  ["offline"],
];

function conceptModel(id = "fake-e5"): EmbeddingModel {
  return {
    id,
    async embed(texts) {
      return texts.map((text) => {
        const vector = new Float32Array(CONCEPTS.length);
        CONCEPTS.forEach((words, index) => {
          for (const word of words) {
            if (text.includes(word)) vector[index] = (vector[index] ?? 0) + 1;
          }
        });
        if (vector.every((value) => value === 0)) vector[CONCEPTS.length - 1] = 0.1;
        // Intentionally unnormalized: the store normalizes.
        return vector;
      });
    },
  };
}

const corpus: CorpusDocument[] = [
  {
    docId: "d1",
    kind: "lesson",
    language: "ja",
    title: "キャッシュの無効化",
    text: "キャッシュを更新したら古いキーを削除する。",
    scope: { level: "repository", orgId: "org-a", repoId: "repo-a" },
    validity: "active",
    duplicateOf: null,
    contradicts: [],
    contentHash: "a".repeat(64),
  },
  {
    docId: "d2",
    kind: "fact",
    language: "ja",
    title: "認証の設定",
    text: "認証トークンは短命にする。",
    scope: { level: "repository", orgId: "org-a", repoId: "repo-a" },
    validity: "active",
    duplicateOf: null,
    contradicts: [],
    contentHash: "b".repeat(64),
  },
];

const cases: EvalCase[] = [
  {
    id: "RB-JAEN-0001",
    category: "ja-en",
    split: "dev",
    query: "cache invalidation",
    queryLanguage: "en",
    intent: "cross-language semantic match",
    principal: {
      id: "agent-1",
      orgId: "org-a",
      grants: [{ level: "repository", orgId: "org-a", repoId: "repo-a" }],
    },
    scope: { level: "repository", orgId: "org-a", repoId: "repo-a" },
    expected: {
      relevant: [{ docId: "d1", grade: 3 }],
      noAnswer: false,
      applicableSkills: [],
      unauthorizedDocIds: [],
    },
    provenance: "synthetic",
    notes: "",
  },
];

describe("E5 inputs and normalization", () => {
  it("prefixes queries and passages differently", () => {
    expect(e5Input("query", "  cache  ")).toBe("query: cache");
    expect(e5Input("passage", "キャッシュ")).toBe("passage: キャッシュ");
  });

  it("L2-normalizes so cosine is a dot product", () => {
    const normalized = l2Normalize(new Float32Array([3, 4]));
    expect(normalized[0]).toBeCloseTo(0.6);
    expect(normalized[1]).toBeCloseTo(0.8);
    expect(Math.hypot(...normalized)).toBeCloseTo(1);
    expect([...l2Normalize(new Float32Array([0, 0]))]).toEqual([0, 0]);
  });
});

describe("chunking", () => {
  it("keeps short text whole and splits long text under the token limit", () => {
    expect(chunkText("  short text ")).toEqual(["short text"]);
    expect(chunkText("   ")).toEqual([]);

    const long = `${"キャッシュの無効化について検討する。".repeat(200)}`;
    expect(estimateTokens(long)).toBeGreaterThan(512);
    const chunks = chunkText(long);
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) expect(estimateTokens(chunk)).toBeLessThanOrEqual(512);
    expect(chunks.join("").replace(/\s/gu, "")).toBe(long.replace(/\s/gu, ""));
  });

  it("hard-splits a single sentence that exceeds the limit", () => {
    const chunks = chunkText("あ".repeat(50), 10);
    expect(chunks).toHaveLength(5);
    expect(chunks.every((chunk) => estimateTokens(chunk) <= 10)).toBe(true);
  });
});

describe("vector storage", () => {
  it("stores normalized vectors bound to content hash and model id", async () => {
    const db = database();
    const engine = new SearchEngine(db);
    engine.upsertDocument({ id: "d1", kind: "lesson", scopeKey: SCOPE, title: "t", text: "body" });
    const model = conceptModel();
    await indexDocumentVectors(db, model, { id: "d1", text: "キャッシュ" });

    const row = db
      .prepare("SELECT vector, content_hash, model_id FROM doc_vectors WHERE id = 'd1'")
      .get() as { vector: Uint8Array; content_hash: string; model_id: string };
    const meta = db.prepare("SELECT content_hash FROM doc_meta WHERE id = 'd1'").get() as {
      content_hash: string;
    };
    expect(row.content_hash).toBe(meta.content_hash);
    expect(row.model_id).toBe("fake-e5");
    const vector = vectorFromBlob(row.vector);
    expect(Math.hypot(...vector)).toBeCloseTo(1);
    db.close();
  });

  it("embeds long documents in bounded batches", async () => {
    const db = database();
    const engine = new SearchEngine(db);
    engine.upsertDocument({ id: "d1", kind: "lesson", scopeKey: SCOPE, title: "t", text: "x" });
    const batches: number[] = [];
    const model: EmbeddingModel = {
      id: "fake-e5",
      async embed(texts) {
        batches.push(texts.length);
        return texts.map(() => new Float32Array([1, 0]));
      },
    };
    await indexDocumentVectors(db, model, { id: "d1", text: "あ".repeat(513 * 40) });
    expect(batches.reduce((sum, size) => sum + size, 0)).toBeGreaterThan(16);
    expect(Math.max(...batches)).toBeLessThanOrEqual(16);
    db.close();
  });

  it("invalidates on content change and on model change", async () => {
    const db = database();
    const engine = new SearchEngine(db);
    engine.upsertDocument({
      id: "d1",
      kind: "lesson",
      scopeKey: SCOPE,
      title: "t",
      text: "before",
    });
    await indexDocumentVectors(db, conceptModel(), { id: "d1", text: "before" });
    expect(staleVectorDocumentIds(db, "fake-e5")).toEqual([]);

    engine.upsertDocument({ id: "d1", kind: "lesson", scopeKey: SCOPE, title: "t", text: "after" });
    expect(staleVectorDocumentIds(db, "fake-e5")).toEqual(["d1"]);
    // The update dropped the vector of the old content.
    expect(denseIndexBytes(db)).toBe(0);

    await indexDocumentVectors(db, conceptModel(), { id: "d1", text: "after" });
    expect(staleVectorDocumentIds(db, "fake-e5")).toEqual([]);
    // A stale vector is never scored, even if it survives a crash.
    db.prepare("UPDATE doc_vectors SET content_hash = 'stale' WHERE id = 'd1'").run();
    const scan = scanDenseVectors(db, {
      modelId: "fake-e5",
      scopeKey: SCOPE,
      queryVector: new Float32Array([1, 0, 0, 0, 0]),
      now: NOW,
    });
    expect(scan.ids).toEqual([]);
    expect(invalidateStaleVectors(db, "fake-e5")).toBe(1);
    await indexDocumentVectors(db, conceptModel(), { id: "d1", text: "after" });

    // A different model invalidates every existing vector.
    expect(staleVectorDocumentIds(db, "other-model")).toEqual(["d1"]);
    expect(invalidateStaleVectors(db, "other-model")).toBe(1);
    expect(denseIndexBytes(db)).toBe(0);
    db.close();
  });
});

describe("exact cosine scan", () => {
  function seed(db: DatabaseSync, count: number): SearchEngine {
    const engine = new SearchEngine(db);
    for (let i = 0; i < count; i += 1) {
      const id = `d${String(i).padStart(3, "0")}`;
      engine.upsertDocument({ id, kind: "lesson", scopeKey: SCOPE, title: id, text: `doc ${i}` });
      const vector = i === 0 ? new Float32Array([1, 0]) : new Float32Array([0.5, 0.5]);
      db.prepare(
        "INSERT INTO doc_vectors (id, chunk, vector, content_hash, model_id) SELECT ?, 0, ?, content_hash, 'fake-e5' FROM doc_meta WHERE id = ?",
      ).run(id, vectorToBlob(l2Normalize(vector)), id);
    }
    return engine;
  }

  it("pages through all vectors within the memory bound", () => {
    const db = database();
    seed(db, 7);
    // Two rows per page: 2 dimensions * 4 bytes + 64 overhead.
    const result = scanDenseVectors(db, {
      modelId: "fake-e5",
      scopeKey: SCOPE,
      queryVector: new Float32Array([1, 0]),
      limit: 100,
      maxScanBytes: 144,
    });
    expect(result.scannedChunks).toBe(7);
    expect(result.scannedDocuments).toBe(7);
    expect(result.ids).toHaveLength(7);
    expect(result.ids[0]).toBe("d000");

    // The bounded top-k keeps the best entries in the same order.
    const top3 = scanDenseVectors(db, {
      modelId: "fake-e5",
      scopeKey: SCOPE,
      queryVector: new Float32Array([1, 0]),
      limit: 3,
      maxScanBytes: 144,
    });
    expect(top3.ids).toEqual(["d000", "d001", "d002"]);
    db.close();
  });

  it("scores a document by its best chunk", () => {
    const db = database();
    const engine = new SearchEngine(db);
    engine.upsertDocument({ id: "d1", kind: "lesson", scopeKey: SCOPE, title: "t", text: "x" });
    const hash = (
      db.prepare("SELECT content_hash FROM doc_meta WHERE id='d1'").get() as {
        content_hash: string;
      }
    ).content_hash;
    const insert = db.prepare(
      "INSERT INTO doc_vectors (id, chunk, vector, content_hash, model_id) VALUES (?, ?, ?, ?, 'fake-e5')",
    );
    insert.run("d1", 0, vectorToBlob(l2Normalize(new Float32Array([0.1, 1]))), hash);
    insert.run("d1", 1, vectorToBlob(l2Normalize(new Float32Array([1, 0]))), hash);

    const scan = scanDenseVectors(db, {
      modelId: "fake-e5",
      scopeKey: SCOPE,
      queryVector: new Float32Array([1, 0]),
      now: NOW,
    });
    expect(scan.ids).toEqual(["d1"]);
    expect(scan.scannedChunks).toBe(2);
    db.close();
  });

  it("enforces scope, status, revocation, expiry and model", () => {
    const db = database();
    const engine = new SearchEngine(db);
    const add = (id: string, overrides: Record<string, unknown>) => {
      engine.upsertDocument({
        id,
        kind: "lesson",
        scopeKey: SCOPE,
        title: id,
        text: id,
        ...overrides,
      });
      db.prepare(
        "INSERT INTO doc_vectors (id, chunk, vector, content_hash, model_id) SELECT ?, 0, ?, content_hash, 'fake-e5' FROM doc_meta WHERE id = ?",
      ).run(id, vectorToBlob(l2Normalize(new Float32Array([1, 0]))), id);
    };
    add("ok", {});
    add("revoked", { status: "revoked" });
    add("superseded", { status: "superseded" });
    add("expired", { expiresAt: "2000-01-01T00:00:00.000Z" });
    add("other-scope", { scopeKey: "org-b__repo-b" });
    add("other-model", {});
    db.prepare("UPDATE doc_vectors SET model_id = 'other' WHERE id = 'other-model'").run();

    const scan = scanDenseVectors(db, {
      modelId: "fake-e5",
      scopeKey: SCOPE,
      queryVector: new Float32Array([1, 0]),
      now: NOW,
      limit: 50,
    });
    expect(scan.ids).toEqual(["ok"]);
    db.close();
  });

  it("returns nothing for an all-zero query vector", () => {
    const db = database();
    seed(db, 3);
    const scan = scanDenseVectors(db, {
      modelId: "fake-e5",
      scopeKey: SCOPE,
      queryVector: new Float32Array([0, 0]),
      now: NOW,
    });
    expect(scan.ids).toEqual([]);
    expect(scan.scannedChunks).toBe(0);
    db.close();
  });

  it("skips vectors of another dimension and applies the similarity floor", () => {
    const db = database();
    const engine = new SearchEngine(db);
    engine.upsertDocument({ id: "d1", kind: "lesson", scopeKey: SCOPE, title: "t", text: "x" });
    engine.upsertDocument({ id: "d2", kind: "lesson", scopeKey: SCOPE, title: "t", text: "y" });
    const hash = (id: string) =>
      (
        db.prepare("SELECT content_hash FROM doc_meta WHERE id = ?").get(id) as {
          content_hash: string;
        }
      ).content_hash;
    const insert = db.prepare(
      "INSERT INTO doc_vectors (id, chunk, vector, content_hash, model_id) VALUES (?, 0, ?, ?, 'fake-e5')",
    );
    insert.run("d1", vectorToBlob(new Float32Array([1, 0, 0])), hash("d1")); // wrong dimension
    insert.run("d2", vectorToBlob(l2Normalize(new Float32Array([0.2, 1]))), hash("d2"));

    const scan = scanDenseVectors(db, {
      modelId: "fake-e5",
      scopeKey: SCOPE,
      queryVector: new Float32Array([1, 0]),
      minSimilarity: 0.5,
      now: NOW,
    });
    expect(scan.ids).toEqual([]);
    // Only documents with a usable vector are counted as scanned.
    expect(scan.scannedDocuments).toBe(1);
    db.close();
  });
});

describe("engine dense arm", () => {
  it("fuses dense by rank through RRF, never by raw score", () => {
    const db = database();
    const engine = new SearchEngine(db);
    engine.upsertDocument({
      id: "d1",
      kind: "lesson",
      scopeKey: SCOPE,
      title: "排他制御",
      text: "SQLiteのロックを取る。",
    });
    db.prepare(
      "INSERT INTO doc_vectors (id, chunk, vector, content_hash, model_id) SELECT 'd1', 0, ?, content_hash, 'fake-e5' FROM doc_meta WHERE id = 'd1'",
    ).run(vectorToBlob(l2Normalize(new Float32Array([1, 0]))));

    const response = engine.search("locking", {
      scopeKey: SCOPE,
      dense: { modelId: "fake-e5", queryVector: new Float32Array([1, 0]), minSimilarity: 0.5 },
    });
    expect(response.plan.arms).toContain("dense");
    const hit = response.hits.find((entry) => entry.documentId === "d1");
    expect(hit?.arms).toEqual([{ arm: "dense", rank: 1 }]);
    // Weight 1 / (k 60 + rank 1): the cosine itself is not used as a score.
    expect(hit?.fusedScore).toBeCloseTo(1 / 61);
    db.close();
  });

  it("reports the dense arm as degraded when it fails", () => {
    const db = database();
    const engine = new SearchEngine(db);
    engine.upsertDocument({
      id: "d1",
      kind: "lesson",
      scopeKey: SCOPE,
      title: "cache",
      text: "cache invalidation",
    });
    db.exec("DROP TABLE doc_vectors");
    const response = engine.search("cache", {
      scopeKey: SCOPE,
      dense: { modelId: "fake-e5", queryVector: new Float32Array([1]), minSimilarity: 0.5 },
    });
    expect(response.plan.degraded).toContain("dense");
    // Error isolation: the lexical arms still answer.
    expect(response.hits.map((hit) => hit.documentId)).toContain("d1");
    db.close();
  });
});

describe("search service", () => {
  function seededEngine(): SearchEngine {
    const db = database();
    const engine = new SearchEngine(db);
    engine.upsertDocument({
      id: "d1",
      kind: "lesson",
      scopeKey: SCOPE,
      title: "キャッシュ",
      text: "キャッシュの無効化。",
    });
    db.prepare(
      "INSERT INTO doc_vectors (id, chunk, vector, content_hash, model_id) SELECT 'd1', 0, ?, content_hash, 'fake-e5' FROM doc_meta WHERE id = 'd1'",
    ).run(vectorToBlob(l2Normalize(new Float32Array([1, 0, 0, 0, 0]))));
    return engine;
  }

  it("embeds the query with the query prefix", async () => {
    const seen: string[] = [];
    const model: EmbeddingModel = {
      id: "fake-e5",
      async embed(texts) {
        seen.push(...texts);
        return texts.map(() => new Float32Array([1, 0, 0, 0, 0]));
      },
    };
    const service = new SearchService(seededEngine(), { model });
    const response = await service.search("cache", { scopeKey: SCOPE });
    expect(seen).toEqual(["query: cache"]);
    expect(response.plan.arms).toContain("dense");
  });

  it("falls back to lexical search when embedding fails", async () => {
    const model: EmbeddingModel = {
      id: "fake-e5",
      async embed() {
        throw new EmbeddingUnavailableError("load-failed", "boom");
      },
    };
    const service = new SearchService(seededEngine(), { model });
    const response = await service.search("キャッシュ", { scopeKey: SCOPE });
    expect(response.plan.degraded).toContain("dense");
    expect(response.hits.map((hit) => hit.documentId)).toContain("d1");
  });

  it("treats an all-zero embedding as unavailable", async () => {
    const model: EmbeddingModel = {
      id: "fake-e5",
      async embed(texts) {
        return texts.map(() => new Float32Array([0, 0, 0, 0, 0]));
      },
    };
    const service = new SearchService(seededEngine(), { model });
    const response = await service.search("キャッシュ", { scopeKey: SCOPE });
    expect(response.plan.degraded).toContain("dense");
    expect(response.hits.map((hit) => hit.documentId)).toContain("d1");
  });

  it("does not arm dense when no model is configured", async () => {
    const service = new SearchService(seededEngine());
    const response = await service.search("キャッシュ", { scopeKey: SCOPE });
    expect(response.plan.arms).not.toContain("dense");
    expect(response.plan.degraded).not.toContain("dense");
  });
});

describe("transformers adapter", () => {
  function library(overrides: Partial<TransformersLike> = {}): TransformersLike {
    return {
      env: {},
      async pipeline() {
        return async (texts) => ({
          tolist: () => texts.map(() => [3, 4]),
        });
      },
      ...overrides,
    };
  }

  it("isolates a missing optional package", async () => {
    const model = new TransformersEmbeddingModel({
      load: async () => {
        throw new Error("module not found");
      },
    });
    await expect(model.embed(["query: x"])).rejects.toMatchObject({
      name: "EmbeddingUnavailableError",
      reason: "not-installed",
    });
  });

  it("configures the cache and offline mode, and normalizes outputs", async () => {
    const env: TransformersLike["env"] = {};
    let received: string[] = [];
    let pipelineOptions: Record<string, unknown> | undefined;
    const lib = library({
      env,
      async pipeline(_task, _model, options) {
        pipelineOptions = options;
        return async (texts) => {
          received = texts;
          return { tolist: () => texts.map(() => [3, 4]) };
        };
      },
    });
    const model = new TransformersEmbeddingModel({
      cacheDir: "/models",
      offline: true,
      load: async () => lib,
    });
    const [vector] = await model.embed(["query: x"]);
    expect(received).toEqual(["query: x"]);
    expect(pipelineOptions).toEqual({ dtype: "q8" });
    expect(env).toEqual({ cacheDir: "/models", allowRemoteModels: false });
    expect(vector?.[0]).toBeCloseTo(0.6);
    expect(vector?.[1]).toBeCloseTo(0.8);
  });

  it("classifies load, memory and inference failures", async () => {
    const broken = new TransformersEmbeddingModel({
      load: async () =>
        library({
          async pipeline() {
            throw new Error("invalid ONNX graph");
          },
        }),
    });
    await expect(broken.embed(["x"])).rejects.toMatchObject({ reason: "load-failed" });

    const oom = new TransformersEmbeddingModel({
      load: async () =>
        library({
          async pipeline() {
            throw new Error("Cannot allocate memory");
          },
        }),
    });
    await expect(oom.embed(["x"])).rejects.toMatchObject({ reason: "out-of-memory" });

    const inference = new TransformersEmbeddingModel({
      load: async () =>
        library({
          async pipeline() {
            return async () => {
              throw new Error("runtime failure");
            };
          },
        }),
    });
    await expect(inference.embed(["x"])).rejects.toMatchObject({ reason: "inference-failed" });
  });

  it("retries loading after a failure", async () => {
    let attempts = 0;
    const model = new TransformersEmbeddingModel({
      load: async () =>
        library({
          async pipeline() {
            attempts += 1;
            if (attempts === 1) throw new Error("transient");
            return async (texts) => ({ tolist: () => texts.map(() => [1, 0]) });
          },
        }),
    });
    await expect(model.embed(["x"])).rejects.toMatchObject({ reason: "load-failed" });
    const [vector] = await model.embed(["x"]);
    expect(attempts).toBe(2);
    expect(vector?.[0]).toBeCloseTo(1);
  });
});

describe("dense vs lexical evaluation", () => {
  async function compare(model: EmbeddingModel) {
    const db = database();
    const engine = new SearchEngine(db);
    for (const document of corpus) {
      engine.upsertDocument({
        id: document.docId,
        kind: document.kind,
        scopeKey: SCOPE,
        title: document.title,
        text: document.text,
        status: document.validity,
      });
      await indexDocumentVectors(db, conceptModel(), {
        id: document.docId,
        text: `${document.title}\n${document.text}`,
      });
    }
    const result = await compareDenseArms({
      db,
      engine,
      cases,
      corpus,
      model,
      now: () => 0,
      minSimilarity: 0.5,
    });
    db.close();
    return result;
  }

  it("reports category metrics, deltas, latency, RSS and index size", async () => {
    const result = await compare(conceptModel());
    expect(result.degradedQueries).toBe(0);
    expect(result.baseline.byCategory["ja-en"]?.cases).toBe(1);
    expect(result.dense.byCategory["ja-en"]?.cases).toBe(1);
    // The cross-language case only matches semantically.
    expect(result.dense.aggregate.mean.recallAtK).toBeGreaterThan(
      result.baseline.aggregate.mean.recallAtK,
    );
    expect(result.delta.recallAtK).toBeGreaterThan(0);
    expect(result.categoryDelta["ja-en"]).toEqual(
      expect.objectContaining({ cases: 1, recallAtK: expect.any(Number) }),
    );
    expect(typeof result.delta.p95LatencyMs).toBe("number");
    expect(result.memory.rssBeforeBytes).toBeGreaterThan(0);
    expect(result.memory.rssAfterBytes).toBeGreaterThan(0);
    expect(result.memory.indexBytes).toBeGreaterThan(0);
  });

  it("degrades every case when the model fails, without failing the run", async () => {
    const failing: EmbeddingModel = {
      id: "fake-e5",
      async embed() {
        throw new Error("offline");
      },
    };
    const result = await compare(failing);
    // Both passage embeddings (corpus.length) and query embeddings (cases.length) fail.
    expect(result.degradedQueries).toBe(cases.length + corpus.length);
    expect(result.dense.aggregate).toEqual(result.baseline.aggregate);
  });
});
