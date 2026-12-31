import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  detectDivergentKnowledgeRecords,
  knowledgeRecordContentHash,
} from "../../src/memory/git/knowledge.js";
import { canonicalJson } from "../../src/shared/hash.js";

let dir: string | undefined;

afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

/** Schema-valid ids: kn_ + 26 Crockford base32 characters. */
const ID_CLEAN = `kn_${"A".repeat(26)}`;
const ID_BENIGN = `kn_${"B".repeat(26)}`;
const ID_CONFLICT = `kn_${"C".repeat(26)}`;
const ID_BAD = `kn_${"D".repeat(26)}`;
const ID_MULTI = `kn_${"E".repeat(26)}`;

/** Minimal schema-complete knowledge record; contentHash matches the production rule. */
function makeRecord(id: string, version: number, statement: string) {
  const body = {
    schemaVersion: 1 as const,
    id,
    kind: "lesson" as const,
    scope: { level: "repository" as const, orgId: "org", repoId: "repo" },
    generatedBy: { principalId: "pr_test" },
    title: statement.slice(0, 40),
    statement,
    confidence: 0.5,
    risk: "R0" as const,
    status: "proposed" as const,
    approvalEpoch: 0,
    version,
    supersedes: [],
    related: [],
    contradicts: [],
    evidence: [{ type: "event" as const, id: "ev_00000000000000000000000001" }],
    durability: "persistent" as const,
    sourceEvents: [],
    text: {
      original: statement,
      normalized: statement.toLowerCase(),
      language: "en" as const,
      spans: [],
      segments: [],
      translations: [],
      aliases: [],
      termRefs: [],
    },
    tags: [],
    createdAt: "2026-12-31T00:00:00.000Z",
    updatedAt: "2026-12-31T00:00:00.000Z",
    classification: "D1" as const,
  };
  return { ...body, contentHash: knowledgeRecordContentHash(body) };
}

function writeRecord(kindDir: string, fileName: string, record: unknown): void {
  mkdirSync(kindDir, { recursive: true });
  writeFileSync(join(kindDir, fileName), `${canonicalJson(record)}\n`);
}

describe("detectDivergentKnowledgeRecords (task 3.3)", () => {
  it("returns empty when no knowledge directory exists", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-div-empty-"));
    expect(detectDivergentKnowledgeRecords(dir)).toEqual([]);
  });

  it("returns empty when each id+version has exactly one file", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-div-clean-"));
    const lessonDir = join(dir, ".schnee", "knowledge", "lesson", ID_CLEAN);
    writeRecord(lessonDir, "1.json", makeRecord(ID_CLEAN, 1, "hello"));
    writeRecord(lessonDir, "2.json", makeRecord(ID_CLEAN, 2, "world"));
    expect(detectDivergentKnowledgeRecords(dir)).toEqual([]);
  });

  it("ignores benign duplicates with identical contentHash", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-div-benign-"));
    const lessonDir = join(dir, ".schnee", "knowledge", "lesson", ID_BENIGN);
    const record = makeRecord(ID_BENIGN, 1, "same content");
    writeRecord(lessonDir, "1.json", record);
    // Same content left behind under a merge-artifact name.
    writeRecord(lessonDir, "1.orig.json", record);
    expect(detectDivergentKnowledgeRecords(dir)).toEqual([]);
  });

  it("detects divergent files with different contentHash for same id+version", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-div-conflict-"));
    const lessonDir = join(dir, ".schnee", "knowledge", "lesson", ID_CONFLICT);
    // Two branches wrote different content for the same logical record.
    writeRecord(lessonDir, "1.json", makeRecord(ID_CONFLICT, 1, "branch A says this"));
    writeRecord(lessonDir, "1.theirs.json", makeRecord(ID_CONFLICT, 1, "branch B says that"));
    const result = detectDivergentKnowledgeRecords(dir);
    expect(result).toHaveLength(1);
    const first = result[0];
    expect(first?.id).toBe(ID_CONFLICT);
    expect(first?.version).toBe(1);
    expect(first?.paths).toHaveLength(2);
    expect(first?.distinctHashes).toBe(2);
  });

  it("skips unparseable JSON without crashing", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-div-bad-"));
    const lessonDir = join(dir, ".schnee", "knowledge", "lesson", ID_BAD);
    mkdirSync(lessonDir, { recursive: true });
    writeFileSync(join(lessonDir, "1.json"), "not valid json{{{");
    writeRecord(lessonDir, "2.json", makeRecord(ID_BAD, 2, "valid"));
    expect(detectDivergentKnowledgeRecords(dir)).toEqual([]);
  });

  it("does not flag different versions of the same id as divergent", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-div-versions-"));
    const lessonDir = join(dir, ".schnee", "knowledge", "lesson", ID_MULTI);
    writeRecord(lessonDir, "1.json", makeRecord(ID_MULTI, 1, "v1"));
    writeRecord(lessonDir, "2.json", makeRecord(ID_MULTI, 2, "v2"));
    writeRecord(lessonDir, "3.json", makeRecord(ID_MULTI, 3, "v3"));
    expect(detectDivergentKnowledgeRecords(dir)).toEqual([]);
  });
});
