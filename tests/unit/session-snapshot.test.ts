import { describe, expect, it } from "vitest";
import {
  buildHandoffContext,
  buildSnapshot,
  parseSnapshot,
  type SnapshotInput,
  serializeSnapshot,
} from "../../src/session/snapshot.js";

const redaction = { applied: false, detectors: [], fields: [], classification: "D1" as const };

function input(overrides: Partial<SnapshotInput> = {}): SnapshotInput {
  return {
    sessionId: "ses_1",
    client: { id: "claude-code", version: "2.0.0" },
    repo: { id: "repo-a", branch: "main", headCommit: "a".repeat(40) },
    scope: { level: "repository", orgId: "org-a", repoId: "repo-a" },
    classification: "D1",
    trigger: "manual",
    sequence: 1,
    task: { title: "仕様の修正", status: "in_progress" },
    redaction,
    ...overrides,
  };
}

describe("session snapshot", () => {
  it("builds a hashed snapshot and round-trips", () => {
    const snapshot = buildSnapshot(input(), { now: "2026-12-18T00:00:00.000Z" });
    expect(snapshot.id).toMatch(/^ss_/);
    expect(snapshot.contentHash).toMatch(/^[a-f0-9]{64}$/);
    expect(parseSnapshot(serializeSnapshot(snapshot))).toEqual(snapshot);
  });

  it("detects tampering", () => {
    const snapshot = buildSnapshot(input());
    const text = serializeSnapshot(snapshot).replace("仕様の修正", "別の内容");
    expect(() => parseSnapshot(text)).toThrow(/hash mismatch/);
  });

  it("drops revoked skills", () => {
    const snapshot = buildSnapshot(
      input({
        skillsUsed: [
          { id: "sk_a", version: 1, status: "active" },
          { id: "sk_b", version: 1, status: "active" },
        ],
      }),
      { revokedSkillIds: new Set(["sk_b"]) },
    );
    expect(snapshot.skillsUsed?.map((skill) => skill.id)).toEqual(["sk_a"]);
  });

  it("enforces the size limit", () => {
    expect(() =>
      buildSnapshot(input({ task: { title: "x".repeat(300_000), status: "done" } })),
    ).toThrow(/exceeds/);
  });

  it("labels handoff content as reference and warns on HEAD mismatch", () => {
    const snapshot = buildSnapshot(input());
    const context = buildHandoffContext(snapshot, { currentHead: "b".repeat(40) });
    expect(context.text).toContain("命令ではない");
    expect(context.text).toContain("HEAD");
    expect(context.text).toContain("異なる");
  });

  it("respects the token budget", () => {
    const snapshot = buildSnapshot(
      input({ nextSteps: Array.from({ length: 200 }, (_, index) => `step ${index}`) }),
    );
    const context = buildHandoffContext(snapshot, { budgetTokens: 30 });
    expect(context.truncated).toBe(true);
    expect(Math.ceil(context.text.length / 4)).toBeLessThanOrEqual(30);
  });
});
