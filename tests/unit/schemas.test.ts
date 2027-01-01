import { describe, expect, it } from "vitest";
import { newId } from "../../src/shared/ids.js";
import {
  approvalRecordSchema,
  knowledgeRecordSchema,
  learningCandidateSchema,
  textRecordSchema,
} from "../../src/shared/schemas.js";

const NOW = "2026-12-18T00:00:00.000Z";
const HASH = "a".repeat(64);

function text() {
  return {
    original: "キャッシュキーを変更する",
    normalized: "キャッシュキーを変更する",
    language: "ja",
  };
}

function knowledge() {
  return {
    schemaVersion: 1,
    id: newId("kn"),
    kind: "lesson",
    scope: { level: "repository", orgId: "org-a", repoId: "repo-a" },
    generatedBy: { principalId: "agent-1" },
    title: "キャッシュキーの変更",
    statement: "キャッシュキーを変えたら古いエントリの削除方法を文書化する。",
    confidence: 0.7,
    risk: "R1",
    status: "active",
    approvalEpoch: 0,
    version: 1,
    evidence: [{ type: "test", id: "test-1" }],
    durability: "persistent",
    text: text(),
    createdAt: NOW,
    updatedAt: NOW,
    classification: "D1",
    contentHash: HASH,
  };
}

describe("knowledge schemas", () => {
  it("accepts a valid knowledge record and fills defaults", () => {
    const parsed = knowledgeRecordSchema.parse(knowledge());
    expect(parsed.supersedes).toEqual([]);
    expect(parsed.tags).toEqual([]);
    expect(parsed.text.translations).toEqual([]);
  });

  it("rejects unknown kinds and missing evidence", () => {
    expect(knowledgeRecordSchema.safeParse({ ...knowledge(), kind: "rumor" }).success).toBe(false);
    expect(knowledgeRecordSchema.safeParse({ ...knowledge(), evidence: [] }).success).toBe(false);
  });

  it("rejects malformed ids and hashes", () => {
    expect(knowledgeRecordSchema.safeParse({ ...knowledge(), id: "kn_123" }).success).toBe(false);
    expect(knowledgeRecordSchema.safeParse({ ...knowledge(), contentHash: "xyz" }).success).toBe(
      false,
    );
  });

  it("rejects an organization scope without orgId", () => {
    expect(
      knowledgeRecordSchema.safeParse({ ...knowledge(), scope: { level: "organization" } }).success,
    ).toBe(false);
  });

  it("keeps forward compatibility by stripping unknown fields", () => {
    const parsed = knowledgeRecordSchema.parse({ ...knowledge(), futureField: true });
    expect("futureField" in parsed).toBe(false);
  });
});

describe("text record", () => {
  it("validates spans", () => {
    expect(
      textRecordSchema.safeParse({
        ...text(),
        spans: [{ start: 0, end: 5, lang: "ja" }],
      }).success,
    ).toBe(true);
    expect(
      textRecordSchema.safeParse({ ...text(), spans: [{ start: 0, end: 5, lang: "xx" }] }).success,
    ).toBe(false);
  });
});

describe("candidate and approval schemas", () => {
  it("accepts a candidate", () => {
    const candidate = {
      schemaVersion: 1,
      id: newId("cd"),
      episodeId: newId("ep"),
      proposedKind: "lesson",
      scope: { level: "component", orgId: "org-a", repoId: "repo-a", component: "src" },
      generatedBy: { principalId: "agent-1" },
      title: "t",
      statement: "s",
      evidence: [{ type: "event", id: newId("ev") }],
      risk: "R1",
      disposition: "new",
      skillRequired: false,
      pipelineVersion: "p1",
      contentHash: HASH,
      createdAt: NOW,
      updatedAt: NOW,
    };
    expect(learningCandidateSchema.safeParse(candidate).success).toBe(true);
    expect(
      learningCandidateSchema.safeParse({ ...candidate, disposition: "promoted" }).success,
    ).toBe(false);
  });

  it("accepts an approval with a human proof reference", () => {
    const approval = {
      schemaVersion: 1,
      id: newId("ap"),
      subject: {
        type: "skill",
        id: newId("sk"),
        version: 1,
        contentHash: HASH,
        manifestDigest: HASH,
      },
      approvalEpoch: 0,
      decision: "approved",
      risk: "R2",
      approver: {
        type: "human",
        id: "u1",
        principalId: "u1",
        role: "approver",
        requestedRole: "approver",
      },
      rationale: "reviewed",
      createdAt: NOW,
      expiresAt: "2026-12-19T00:00:00.000Z",
      chainPosition: 0,
      scopeKey: "org-a__repo-a",
      prevHash: null,
      hash: HASH,
      humanProofRef: newId("hap"),
    };
    expect(approvalRecordSchema.safeParse(approval).success).toBe(true);
    expect(approvalRecordSchema.safeParse({ ...approval, prevHash: "not-a-hash" }).success).toBe(
      false,
    );
  });

  it("rejects R2 approval without humanProofRef (task 7.4)", () => {
    const base = {
      schemaVersion: 1,
      id: newId("ap"),
      subject: {
        type: "skill",
        id: newId("sk"),
        version: 1,
        contentHash: HASH,
        manifestDigest: HASH,
      },
      approvalEpoch: 0,
      decision: "approved",
      risk: "R2",
      approver: {
        type: "human",
        id: "u1",
        principalId: "u1",
        role: "approver",
        requestedRole: "approver",
      },
      rationale: "reviewed",
      createdAt: NOW,
      expiresAt: "2026-12-19T00:00:00.000Z",
      chainPosition: 0,
      scopeKey: "org-a__repo-a",
      prevHash: null,
      hash: HASH,
    };
    // Missing humanProofRef must fail for R2
    const result = approvalRecordSchema.safeParse(base);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.some((i) => i.message === "R2 requires humanProofRef")).toBe(true);
    }
  });

  it("rejects R2 approval with non-human approver (task 7.4)", () => {
    const base = {
      schemaVersion: 1,
      id: newId("ap"),
      subject: {
        type: "skill",
        id: newId("sk"),
        version: 1,
        contentHash: HASH,
        manifestDigest: HASH,
      },
      approvalEpoch: 0,
      decision: "approved",
      risk: "R2",
      approver: {
        type: "agent",
        id: "a1",
        principalId: "a1",
        role: "approver",
        requestedRole: "approver",
      },
      rationale: "auto-approved",
      createdAt: NOW,
      expiresAt: "2026-12-19T00:00:00.000Z",
      chainPosition: 0,
      scopeKey: "org-a__repo-a",
      prevHash: null,
      hash: HASH,
      humanProofRef: newId("hap"),
    };
    // Agent approver must fail for R2 even with humanProofRef
    const result = approvalRecordSchema.safeParse(base);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.some((i) => i.message === "R2 approver must be human")).toBe(true);
    }
  });
});
