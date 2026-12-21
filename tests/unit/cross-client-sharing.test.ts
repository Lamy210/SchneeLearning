import { describe, expect, it } from "vitest";
import { knowledgeRecordContentHash } from "../../src/memory/git/knowledge.js";
import { newId } from "../../src/shared/ids.js";
import { type KnowledgeRecord, knowledgeRecordSchema } from "../../src/shared/schemas.js";
import {
  attributionSummary,
  evaluateShareClassification,
  evaluateShareScopeKey,
  prepareSharedKnowledgeRecord,
  prepareSharedSkillRecord,
  type ShareAttribution,
  SharedKnowledgeStore,
} from "../../src/sharing/records.js";
import type { SkillVersionRecord } from "../../src/skill/record.js";

const NOW = "2026-12-19T00:00:00.000Z";
const SCOPE = "org-a__repo-a";

const ATTRIBUTION: ShareAttribution = {
  client: "claude-code",
  at: NOW,
  sessionId: "ses_1",
  agentId: "agent-1",
};

function knowledge(overrides: Partial<KnowledgeRecord> = {}): KnowledgeRecord {
  const parsed = knowledgeRecordSchema.parse({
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
    text: {
      original: "キャッシュキーを変えたら古いエントリの削除方法を文書化する。",
      normalized: "キャッシュキーを変えたら古いエントリの削除方法を文書化する。",
      language: "ja",
    },
    createdAt: NOW,
    updatedAt: NOW,
    classification: "D1",
    contentHash: "a".repeat(64),
    ...overrides,
  });
  return { ...parsed, contentHash: knowledgeRecordContentHash(parsed) };
}

function skill(overrides: Partial<SkillVersionRecord> = {}): SkillVersionRecord {
  return {
    id: "sk_1",
    lineageId: "lin_1",
    name: "cache-fix",
    version: 1,
    status: "active",
    statusVersion: 5,
    approvalEpoch: 2,
    contentHash: "c".repeat(64),
    manifestDigest: "m".repeat(64),
    classification: "D1",
    risk: "R1",
    capabilities: [],
    scopeKey: SCOPE,
    appliesWhen: ["cache miss"],
    notAppliesWhen: [],
    requires: [],
    conflictsWith: [],
    generatedByPrincipalId: "agent-1",
    history: [
      {
        at: NOW,
        to: "quarantined",
        version: 1,
        contentHash: "c".repeat(64),
        actor: { type: "system", id: "external-registry" },
        reason: "imported",
      },
      {
        at: "2026-12-20T00:00:00.000Z",
        from: "quarantined",
        to: "active",
        version: 1,
        contentHash: "c".repeat(64),
        actor: { type: "human", id: "user-1" },
        reason: "approved",
      },
    ],
    ...overrides,
  };
}

describe("share scope policy", () => {
  it("never shares session scopes and requires consent for personal scopes", () => {
    expect(evaluateShareScopeKey("session__ses_1")).toEqual({
      ok: false,
      reason: "session-scope",
    });
    expect(evaluateShareScopeKey("personal__user-1")).toEqual({
      ok: false,
      reason: "personal-without-consent",
    });
    expect(evaluateShareScopeKey("personal__user-1", { personalConsent: true })).toEqual({
      ok: true,
    });
    expect(evaluateShareScopeKey(SCOPE, { allowedScopeKeys: ["other__repo"] })).toEqual({
      ok: false,
      reason: "scope-not-allowed",
    });
    expect(evaluateShareScopeKey(SCOPE, { allowedScopeKeys: [SCOPE] })).toEqual({ ok: true });
  });
});

describe("sharing knowledge records", () => {
  it("keeps only the common schema and reports excluded client fields", () => {
    const raw = {
      ...knowledge(),
      clientSpecific: { hookName: "PostToolUse", sessionFile: "/tmp/raw.jsonl" },
      cwd: "/Users/someone/repo",
    } as KnowledgeRecord;
    const result = prepareSharedKnowledgeRecord({ record: raw, attribution: ATTRIBUTION });
    if (!result.ok) throw new Error(result.detail);
    expect(result.excludedFields.sort()).toEqual(["clientSpecific", "cwd"]);
    const payload = result.shared.record.payload as Record<string, unknown>;
    expect(payload.clientSpecific).toBeUndefined();
    expect(payload.cwd).toBeUndefined();
  });

  it("recomputes the content hash when fields are stripped", () => {
    const base = knowledge();
    const raw = { ...base, clientSpecific: true } as unknown as KnowledgeRecord;
    // The client-side hash covered the client-specific field.
    raw.contentHash = knowledgeRecordContentHash(raw);
    const result = prepareSharedKnowledgeRecord({ record: raw, attribution: ATTRIBUTION });
    if (!result.ok) throw new Error(result.detail);
    expect(result.contentHashChanged).toBe(true);
    expect(result.shared.record.contentHash).toBe(base.contentHash);
  });

  it("enforces the scope policy", () => {
    const personal = knowledge({ scope: { level: "personal", ownerId: "user-1" } });
    expect(prepareSharedKnowledgeRecord({ record: personal, attribution: ATTRIBUTION })).toEqual(
      expect.objectContaining({
        ok: false,
        reason: "scope-refused",
        detail: "personal-without-consent",
      }),
    );
    expect(
      prepareSharedKnowledgeRecord({
        record: personal,
        attribution: ATTRIBUTION,
        policy: { personalConsent: true },
      }),
    ).toEqual(expect.objectContaining({ ok: true }));
  });

  it("requires complete attribution, including the approver for approved records", () => {
    const approved = knowledge({ approvalRef: newId("ap") });
    expect(
      prepareSharedKnowledgeRecord({
        record: approved,
        attribution: { ...ATTRIBUTION, client: "" },
      }),
    ).toEqual(expect.objectContaining({ ok: false, reason: "invalid-attribution" }));
    expect(
      prepareSharedKnowledgeRecord({
        record: approved,
        attribution: { ...ATTRIBUTION, at: "not-a-date" },
      }),
    ).toEqual(expect.objectContaining({ ok: false, reason: "invalid-attribution" }));
    expect(prepareSharedKnowledgeRecord({ record: approved, attribution: ATTRIBUTION })).toEqual(
      expect.objectContaining({
        ok: false,
        detail: expect.stringContaining("approver"),
      }),
    );
    expect(
      prepareSharedKnowledgeRecord({
        record: approved,
        attribution: { ...ATTRIBUTION, approverId: "user-1" },
      }),
    ).toEqual(expect.objectContaining({ ok: true }));
  });

  it("shares D2 only under the human-approval exception", () => {
    const d2 = knowledge({ classification: "D2" });
    expect(prepareSharedKnowledgeRecord({ record: d2, attribution: ATTRIBUTION })).toEqual(
      expect.objectContaining({
        ok: false,
        reason: "classification-refused",
        detail: "d2-without-human-approval",
      }),
    );
    expect(
      prepareSharedKnowledgeRecord({
        record: d2,
        attribution: { ...ATTRIBUTION, approverId: "user-1" },
      }),
    ).toEqual(expect.objectContaining({ ok: true }));

    const d2Skill = skill({ classification: "D2" });
    expect(prepareSharedSkillRecord({ record: d2Skill, attribution: ATTRIBUTION })).toEqual(
      expect.objectContaining({ ok: false, reason: "classification-refused" }),
    );
    expect(
      prepareSharedSkillRecord({
        record: d2Skill,
        attribution: { ...ATTRIBUTION, approverId: "user-1" },
      }),
    ).toEqual(expect.objectContaining({ ok: true }));

    // A whitespace-only approver is no proof, and unknown classifications fail closed.
    expect(
      prepareSharedKnowledgeRecord({
        record: d2,
        attribution: { ...ATTRIBUTION, approverId: "   " },
      }),
    ).toEqual(expect.objectContaining({ ok: false, reason: "classification-refused" }));
    expect(evaluateShareClassification("D0", ATTRIBUTION)).toEqual({ ok: true });
    expect(evaluateShareClassification("D1", ATTRIBUTION)).toEqual({ ok: true });
    expect(evaluateShareClassification("D3", ATTRIBUTION)).toEqual({
      ok: false,
      reason: "unknown-classification",
    });
    expect(evaluateShareClassification(undefined, ATTRIBUTION)).toEqual({
      ok: false,
      reason: "unknown-classification",
    });
  });

  it("refuses credential material in the payload", () => {
    const withSecret = knowledge({ statement: "api key: token=supersecretvalue" });
    expect(prepareSharedKnowledgeRecord({ record: withSecret, attribution: ATTRIBUTION })).toEqual(
      expect.objectContaining({ ok: false, reason: "payload-refused" }),
    );
  });

  it("summarizes attribution for audit", () => {
    const result = prepareSharedKnowledgeRecord({
      record: knowledge(),
      attribution: { ...ATTRIBUTION, approverId: "user-1" },
    });
    if (!result.ok) throw new Error(result.detail);
    expect(attributionSummary(result.shared)).toEqual({
      id: result.shared.record.id,
      client: "claude-code",
      at: NOW,
      sessionId: "ses_1",
      agentId: "agent-1",
      approverId: "user-1",
    });
  });
});

describe("sharing skill records", () => {
  it("whitelists common fields and applies the scope policy", () => {
    const raw = { ...skill(), clientHook: "x" } as unknown as SkillVersionRecord;
    const result = prepareSharedSkillRecord({ record: raw, attribution: ATTRIBUTION });
    if (!result.ok) throw new Error(result.detail);
    expect(result.excludedFields).toEqual(["clientHook"]);
    expect((result.shared.record.payload as Record<string, unknown>).clientHook).toBeUndefined();
    expect(result.shared.record).toEqual(
      expect.objectContaining({
        kind: "skill",
        id: "sk_1",
        scopeKey: SCOPE,
        updatedAt: "2026-12-20T00:00:00.000Z",
      }),
    );

    expect(
      prepareSharedSkillRecord({
        record: skill({ scopeKey: "personal__user-1" }),
        attribution: ATTRIBUTION,
      }),
    ).toEqual(expect.objectContaining({ ok: false, reason: "scope-refused" }));
  });
});

describe("shared knowledge store", () => {
  it("keeps both offline updates and holds unresolved conflicts", () => {
    const store = new SharedKnowledgeStore(() => NOW);
    const base = knowledge();
    const fromA = prepareSharedKnowledgeRecord({
      record: {
        ...base,
        statement: "client A version",
        text: { ...base.text, original: "client A version", normalized: "client A version" },
      },
      attribution: { ...ATTRIBUTION, client: "claude-code" },
    });
    const fromB = prepareSharedKnowledgeRecord({
      record: {
        ...base,
        statement: "client B version",
        text: { ...base.text, original: "client B version", normalized: "client B version" },
      },
      attribution: { ...ATTRIBUTION, client: "opencode" },
    });
    if (!fromA.ok || !fromB.ok) throw new Error("fixtures must be shareable");

    expect(store.stage(fromA.shared)).toEqual({ queued: true });
    expect(store.stage(fromB.shared)).toEqual({ queued: true });
    // Neither offline update is dropped by the queue.
    expect(store.pending()).toHaveLength(2);

    const drained = store.drain();
    expect(drained).toHaveLength(2);
    expect(store.pending()).toHaveLength(0);

    const applied = store.receive([fromA.shared, fromB.shared]);
    expect(applied.applied).toHaveLength(1);
    expect(applied.conflicts[0]).toEqual(expect.objectContaining({ held: true }));
    expect(store.records()).toHaveLength(1);
    expect(store.held()).toHaveLength(2);

    // Re-receiving the same batch is idempotent.
    const again = store.receive([fromA.shared, fromB.shared]);
    expect(again.applied).toHaveLength(0);
    expect(store.held()).toHaveLength(2);
  });

  it("resolves a newer version and enforces scope visibility", () => {
    const store = new SharedKnowledgeStore(() => NOW);
    const first = prepareSharedKnowledgeRecord({ record: knowledge(), attribution: ATTRIBUTION });
    if (!first.ok) throw new Error(first.detail);
    store.receive([first.shared]);

    const newer = prepareSharedKnowledgeRecord({
      record: knowledge({
        id: first.shared.record.id,
        version: 2,
        updatedAt: "2026-12-20T00:00:00.000Z",
        statement: "newer statement",
      }),
      attribution: ATTRIBUTION,
    });
    if (!newer.ok) throw new Error(newer.detail);
    const applied = store.receive([newer.shared]);
    expect(applied.conflicts[0]).toEqual(
      expect.objectContaining({ held: false, reason: "later update in the same scope" }),
    );
    expect(store.records()[0]?.version).toBe(2);

    expect(store.visible([SCOPE])).toHaveLength(1);
    expect(store.visible(["org-b__repo-b"])).toHaveLength(0);
  });
});
