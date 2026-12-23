import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  attachTranslation,
  type CompileKnowledgeInput,
  compareSuccessRates,
  compileSkill,
  evaluateSkillCases,
  evolveSkill,
  type SkillLlmPort,
  withEvaluation,
} from "../../src/skill/evolution.js";
import { computeContentHash, type SkillVersionRecord } from "../../src/skill/record.js";

const NOW = "2026-12-19T00:00:00.000Z";
const SCOPE = "org-a__repo-a";

function knowledge(overrides: Partial<CompileKnowledgeInput> = {}): CompileKnowledgeInput {
  return {
    id: "kn_1",
    kind: "lesson",
    status: "active",
    title: "キャッシュキーの変更",
    statement: "キャッシュキーを変えたら古いエントリの削除方法を文書化する。",
    original: "キャッシュキーを変えたら古いエントリの削除方法を文書化する。",
    language: "ja",
    appliesWhen: ["キャッシュキーを変更する"],
    notAppliesWhen: ["読み取り専用のキャッシュ"],
    sourceEvents: ["ev_1"],
    commit: "abc123",
    ...overrides,
  };
}

function compileOptions(overrides: Partial<Parameters<typeof compileSkill>[1]> = {}) {
  return { name: "cache-fix", lineageId: "lin_1", scopeKey: SCOPE, ...overrides };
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
    capabilities: ["read"],
    scopeKey: SCOPE,
    appliesWhen: ["cache miss"],
    notAppliesWhen: [],
    requires: [],
    conflictsWith: [],
    generatedByPrincipalId: "agent-1",
    history: [],
    ...overrides,
  };
}

describe("skill compiler", () => {
  it("compiles only Active knowledge", async () => {
    await expect(
      compileSkill([knowledge({ status: "proposed" })], compileOptions()),
    ).rejects.toThrow(/only Active knowledge.*kn_1 \(proposed\)/);
    await expect(
      compileSkill([knowledge({ status: "revoked" })], compileOptions()),
    ).rejects.toThrow(/revoked/);
    await expect(compileSkill([], compileOptions())).rejects.toThrow(/at least one/);
  });

  it("renders the deterministic template with provenance", async () => {
    const compiled = await compileSkill([knowledge()], compileOptions());
    expect(compiled.status).toBe("pending_approval");
    expect(compiled.body).toContain("## トリガー");
    expect(compiled.body).toContain("## 手順");
    expect(compiled.body).toContain("## 前提");
    expect(compiled.body).toContain("## 使わないとき");
    expect(compiled.body).toContain("## 検証");
    expect(compiled.provenance).toEqual({
      knowledgeIds: ["kn_1"],
      events: ["ev_1"],
      commits: ["abc123"],
    });
    expect(compiled.contentHash).toBe(
      computeContentHash([{ path: "SKILL.md", sha256: sha256Of(compiled.body), mode: 0o600 }]),
    );
    expect(compiled.manifestDigest).toMatch(/^[a-f0-9]{64}$/);

    const again = await compileSkill([knowledge()], compileOptions());
    expect(again.body).toBe(compiled.body);
    expect(again.contentHash).toBe(compiled.contentHash);
  });

  it("dedupes repeated knowledge ids", async () => {
    const compiled = await compileSkill([knowledge(), knowledge()], compileOptions());
    expect(compiled.provenance.knowledgeIds).toEqual(["kn_1"]);
  });

  it("uses a validated LLM supplement only when it is safe", async () => {
    const valid: SkillLlmPort = {
      async complete() {
        return JSON.stringify({ summary: "summary", steps: ["step one"] });
      },
    };
    const compiled = await compileSkill([knowledge()], compileOptions({ llm: valid }));
    expect(compiled.llm).toEqual({ used: true });
    expect(compiled.body).toContain("summary");
    expect(compiled.body).toContain("- step one");

    const invalid: SkillLlmPort = {
      async complete() {
        return "not json";
      },
    };
    const discarded = await compileSkill([knowledge()], compileOptions({ llm: invalid }));
    expect(discarded.llm?.used).toBe(false);
    expect(discarded.llm?.discarded).toContain("schema");

    const unsafe: SkillLlmPort = {
      async complete() {
        return JSON.stringify({ summary: "token=supersecret", steps: ["x"] });
      },
    };
    const refused = await compileSkill([knowledge()], compileOptions({ llm: unsafe }));
    expect(refused.llm?.used).toBe(false);
    expect(refused.body).not.toContain("supersecret");

    const broken: SkillLlmPort = {
      async complete() {
        throw new Error("model offline");
      },
    };
    const failed = await compileSkill([knowledge()], compileOptions({ llm: broken }));
    expect(failed.llm).toEqual({ used: false, discarded: "model offline" });
  });
});

describe("bilingual generation", () => {
  it("keeps the original while adding sourced translations", async () => {
    const compiled = await compileSkill([knowledge()], compileOptions());
    const translated = attachTranslation(compiled, {
      language: "en",
      text: "Document stale entry removal.",
      source: "llm",
      confidence: 0.8,
    });
    expect(translated.body).toBe(compiled.body);
    expect(translated.contentHash).toBe(compiled.contentHash);
    expect(translated.translations).toEqual([
      { language: "en", text: "Document stale entry removal.", source: "llm", confidence: 0.8 },
    ]);
    expect(translated.appliesWhen).toEqual(compiled.appliesWhen);
    expect(translated.scopeKey).toBe(compiled.scopeKey);

    const replaced = attachTranslation(translated, {
      language: "en",
      text: "Revised translation.",
      source: "human",
      confidence: 1,
    });
    expect(replaced.body).toBe(compiled.body);
    expect(replaced.translations).toHaveLength(1);
    expect(replaced.translations[0]?.text).toBe("Revised translation.");
  });

  it("rejects unsafe translations", async () => {
    const compiled = await compileSkill([knowledge()], compileOptions());
    expect(() =>
      attachTranslation(compiled, { language: "en", text: "", source: "llm", confidence: 1 }),
    ).toThrow(/required/);
    expect(() =>
      attachTranslation(compiled, {
        language: "en",
        text: "token=supersecret",
        source: "llm",
        confidence: 1,
      }),
    ).toThrow(/credential/);
    expect(() =>
      attachTranslation(compiled, { language: "en", text: "x", source: "llm", confidence: 2 }),
    ).toThrow(/confidence/);
  });
});

describe("skill evaluation", () => {
  it("blocks approval on misapplication or regression", () => {
    const misapplied = evaluateSkillCases([
      { taskId: "t1", applies: true, succeeded: false },
      { taskId: "t2", applies: true, succeeded: true },
    ]);
    expect(misapplied.misapplications).toBe(1);
    expect(misapplied.acceptable).toBe(false);
    expect(misapplied.reasons.join()).toContain("misapplication");

    const regressed = evaluateSkillCases([
      { taskId: "t1", applies: true, succeeded: false, baselineSucceeded: true },
      { taskId: "t2", applies: true, succeeded: true, baselineSucceeded: true },
    ]);
    expect(regressed.regressions).toBe(1);
    expect(regressed.acceptable).toBe(false);
    expect(regressed.reasons.join()).toContain("regression");
  });

  it("accepts a successful candidate and records it as the approval basis", async () => {
    const evaluation = evaluateSkillCases([
      { taskId: "t1", applies: true, succeeded: true, baselineSucceeded: true },
      { taskId: "t2", applies: true, succeeded: true, baselineSucceeded: false },
      { taskId: "t3", applies: false, succeeded: false },
    ]);
    expect(evaluation.acceptable).toBe(true);
    expect(evaluation.applicableSuccessRate).toBe(1);

    const compiled = await compileSkill([knowledge()], compileOptions());
    expect(withEvaluation(compiled, evaluation)).toEqual(expect.objectContaining({ evaluation }));
  });

  it("does not accept a candidate without applicable cases", () => {
    const evaluation = evaluateSkillCases([{ taskId: "t1", applies: false, succeeded: false }]);
    expect(evaluation.acceptable).toBe(false);
    expect(evaluation.reasons.join()).toContain("no applicable");
  });
});

describe("skill evolution", () => {
  async function compiled() {
    return compileSkill([knowledge()], compileOptions());
  }

  it("creates a new version that stays pending approval and supersedes only on approval", async () => {
    const result = evolveSkill({
      current: skill(),
      compiled: await compiled(),
      now: NOW,
      kind: "update",
      newId: "sk_2",
    });
    expect(result.next).toEqual(
      expect.objectContaining({
        id: "sk_2",
        version: 2,
        status: "pending_approval",
        approvalEpoch: 3,
        lineageId: "lin_1",
      }),
    );
    expect(result.next.history[0]?.reason).toContain("update from sk_1");
    expect(result.supersedeOnApproval).toEqual([
      expect.objectContaining({ id: "sk_1", status: "superseded", statusVersion: 6 }),
    ]);
    // The current version stays active until approval.
    expect(skill().status).toBe("active");
  });

  it("merges same-lineage records into a new version", async () => {
    const other = skill({ id: "sk_other", version: 4, capabilities: ["write"] });
    const result = evolveSkill({
      current: skill(),
      merged: [other],
      compiled: await compiled(),
      now: NOW,
      kind: "merge",
      newId: "sk_3",
    });
    expect(result.next.version).toBe(5);
    expect(result.next.capabilities).toEqual(["read", "write"]);
    expect(result.supersedeOnApproval.map((item) => item.id)).toEqual(["sk_1", "sk_other"]);
    expect(() =>
      evolveSkill({
        current: skill(),
        merged: [skill({ id: "sk_x", lineageId: "lin_other" })],
        compiled: result.next as never,
        now: NOW,
        kind: "merge",
        newId: "sk_4",
      }),
    ).toThrow(/lineage/);
  });

  it("rolls back only from approved content, as a new version", async () => {
    const revoked = skill({ id: "sk_old", status: "revoked" });
    expect(() =>
      evolveSkill({
        current: skill(),
        compiled: {} as never,
        now: NOW,
        kind: "rollback",
        newId: "sk_5",
        rollbackSource: revoked,
      }),
    ).toThrow(/revoked/);
    expect(() =>
      evolveSkill({
        current: skill(),
        compiled: {} as never,
        now: NOW,
        kind: "rollback",
        newId: "sk_5",
      }),
    ).toThrow(/approved source/);

    const superseded = skill({ id: "sk_prev", status: "superseded", version: 2 });
    const result = evolveSkill({
      current: skill(),
      compiled: await compiled(),
      now: NOW,
      kind: "rollback",
      newId: "sk_6",
      rollbackSource: superseded,
    });
    expect(result.next.status).toBe("pending_approval");
    expect(result.next.history[0]?.reason).toContain("rollback to sk_prev");
    // The superseded source is never reactivated.
    expect(result.supersedeOnApproval.map((item) => item.id)).toEqual(["sk_1"]);
  });

  it("records success-rate changes", () => {
    expect(compareSuccessRates(0.5, 0.75)).toEqual({
      before: 0.5,
      after: 0.75,
      delta: 0.25,
      improved: true,
    });
    expect(compareSuccessRates(0.8, 0.6).improved).toBe(false);
  });
});

function sha256Of(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}
