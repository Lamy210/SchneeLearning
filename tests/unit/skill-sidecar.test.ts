import { describe, expect, it } from "vitest";
import type { SkillVersionRecord } from "../../src/skill/record.js";
import {
  parseSkillSidecar,
  SKILL_SIDECAR_FILE,
  serializeSkillSidecar,
} from "../../src/skill/sidecar.js";

function record(overrides: Partial<SkillVersionRecord> = {}): SkillVersionRecord {
  return {
    id: "sk_a",
    lineageId: "lin_a",
    name: "pdf",
    version: 2,
    status: "active",
    statusVersion: 3,
    approvalEpoch: 1,
    contentHash: "a".repeat(64),
    manifestDigest: "b".repeat(64),
    classification: "D1",
    risk: "R1",
    capabilities: ["file-read"],
    scopeKey: "org-a__repo-a",
    appliesWhen: ["pdf"],
    notAppliesWhen: [],
    requires: ["lin_other"],
    conflictsWith: ["sk_b"],
    generatedByPrincipalId: "agent-1",
    lastReviewerId: "human-1",
    history: [
      {
        at: "2026-12-20T00:00:00.000Z",
        to: "captured",
        version: 1,
        contentHash: "a".repeat(64),
        actor: { type: "system", id: "ingest" },
        reason: "captured from episode",
      },
      {
        at: "2026-12-21T00:00:00.000Z",
        from: "captured",
        to: "active",
        version: 1,
        contentHash: "a".repeat(64),
        actor: { type: "human", id: "human-1" },
        reason: "approved",
      },
    ],
    ...overrides,
  };
}

describe("schnee.skill.json sidecar (SKL-001)", () => {
  it("round-trips a record through serialization", () => {
    const original = record();
    const serialized = serializeSkillSidecar(original);
    expect(serialized.endsWith("\n")).toBe(true);
    expect(JSON.parse(serialized).schemaVersion).toBe(1);
    expect(parseSkillSidecar(serialized)).toEqual(original);
    // Stable: serializing the parsed record yields the same file.
    expect(serializeSkillSidecar(parseSkillSidecar(serialized))).toBe(serialized);
  });

  it("keeps optional fields absent instead of undefined", () => {
    const { lastReviewerId, ...withoutReviewer } = record();
    expect(lastReviewerId).toBeDefined();
    const parsed = parseSkillSidecar(serializeSkillSidecar({ ...withoutReviewer, history: [] }));
    expect(Object.hasOwn(parsed, "lastReviewerId")).toBe(false);
  });

  it("rejects unknown or control fields", () => {
    const sidecar = JSON.parse(serializeSkillSidecar(record()));
    sidecar.record.scope = "org-a__repo-a";
    expect(() => parseSkillSidecar(JSON.stringify(sidecar))).toThrow(/invalid schnee\.skill\.json/);
    sidecar.record = record();
    sidecar.record.status = "enabled";
    expect(() => parseSkillSidecar(JSON.stringify(sidecar))).toThrow(/status/);
  });

  it("rejects malformed JSON and wrong versions", () => {
    expect(() => parseSkillSidecar("{")).toThrow(
      new RegExp(SKILL_SIDECAR_FILE.replace(".", "\\.")),
    );
    expect(() => parseSkillSidecar(JSON.stringify({ schemaVersion: 2, record: record() }))).toThrow(
      /schemaVersion/,
    );
  });

  it("rejects a missing required field", () => {
    const sidecar = JSON.parse(serializeSkillSidecar(record()));
    delete sidecar.record.manifestDigest;
    expect(() => parseSkillSidecar(JSON.stringify(sidecar))).toThrow(/manifestDigest/);
  });
});
