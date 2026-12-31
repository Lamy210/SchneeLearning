import { describe, expect, it } from "vitest";
import { knowledgeRecordContentHash } from "../../src/memory/git/knowledge.js";
import {
  LATEST_KNOWLEDGE_SCHEMA_VERSION,
  migrateKnowledgeRecord,
} from "../../src/memory/git/migrate-record.js";

function makeV1Record() {
  return {
    schemaVersion: 1 as const,
    id: "kn_00000000000000000000000001",
    kind: "lesson" as const,
    scope: { level: "repository" as const, orgId: "TestOrg", repoId: "TestRepo" },
    generatedBy: { principalId: "pr_test" },
    title: "Migration test",
    statement: "This record tests schema migration.",
    confidence: 0.8,
    risk: "R0" as const,
    status: "active" as const,
    approvalEpoch: 0,
    version: 1,
    evidence: [{ type: "event" as const, id: "ev_00000000000000000000000001" }],
    durability: "persistent" as const,
    sourceEvents: [],
    supersedes: [],
    related: [],
    contradicts: [],
    text: {
      original: "This record tests schema migration.",
      normalized: "this record tests schema migration.",
      language: "en" as const,
      spans: [],
      segments: [],
      translations: [],
      aliases: [],
      termRefs: [],
    },
    tags: ["migration"],
    createdAt: "2026-12-31T00:00:00.000Z",
    updatedAt: "2026-12-31T00:00:00.000Z",
    classification: "D1" as const,
  };
}

describe("migrateKnowledgeRecord", () => {
  it("accepts a valid v1 record and preserves contentHash", () => {
    const body = makeV1Record();
    const expectedHash = knowledgeRecordContentHash(body);
    const record = { ...body, contentHash: expectedHash };

    const migrated = migrateKnowledgeRecord(record);

    expect(migrated.schemaVersion).toBe(1);
    expect(migrated.id).toBe(body.id);
    expect(migrated.contentHash).toBe(expectedHash);
    expect(migrated.statement).toBe(body.statement);
  });

  it("reports current latest version as 1", () => {
    expect(LATEST_KNOWLEDGE_SCHEMA_VERSION).toBe(1);
  });

  it("rejects non-object input", () => {
    expect(() => migrateKnowledgeRecord(null)).toThrow(/not an object/);
    expect(() => migrateKnowledgeRecord("string")).toThrow(/not an object/);
    expect(() => migrateKnowledgeRecord(42)).toThrow(/not an object/);
  });

  it("rejects invalid schemaVersion", () => {
    const base = makeV1Record();
    expect(() => migrateKnowledgeRecord({ ...base, schemaVersion: 0 })).toThrow(
      /invalid schemaVersion/,
    );
    expect(() => migrateKnowledgeRecord({ ...base, schemaVersion: -1 })).toThrow(
      /invalid schemaVersion/,
    );
    expect(() => migrateKnowledgeRecord({ ...base, schemaVersion: "1" })).toThrow(
      /invalid schemaVersion/,
    );
  });

  it("attempts to parse newer schemaVersion (forward compat)", () => {
    // A v2 record that is structurally identical to v1 should still parse
    // because knowledgeRecordSchema uses .passthrough-like behavior for
    // unknown fields via z.object (strict is NOT set on knowledgeRecordSchema).
    // However, schemaVersion: z.literal(1) will reject version 2.
    // This test documents the current behavior: newer versions fail validation.
    const base = makeV1Record();
    const v2 = { ...base, schemaVersion: 2, contentHash: knowledgeRecordContentHash(base) };

    // Current implementation: z.literal(1) rejects version 2.
    // Future: add migration step v2→v1 or update schema to accept v2.
    expect(() => migrateKnowledgeRecord(v2)).toThrow();
  });

  it("preserves all required fields through migration", () => {
    const body = makeV1Record();
    const hash = knowledgeRecordContentHash(body);
    const record = { ...body, contentHash: hash, approvalRef: "ap_00000000000000000000000001" };

    const migrated = migrateKnowledgeRecord(record);

    expect(migrated.kind).toBe("lesson");
    expect(migrated.scope).toEqual(body.scope);
    expect(migrated.generatedBy).toEqual(body.generatedBy);
    expect(migrated.approvalRef).toBe("ap_00000000000000000000000001");
    expect(migrated.tags).toEqual(["migration"]);
    expect(migrated.text.normalized).toBe(body.text.normalized);
  });
});
