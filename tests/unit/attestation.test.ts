import { describe, expect, it } from "vitest";
import { type AttestationSubject, compareSubjects } from "../../src/verify/attestation.js";

const base: AttestationSubject = {
  commit: "a".repeat(40),
  treeHash: "b".repeat(40),
  dirty: false,
  configDigest: "c".repeat(64),
};

describe("compareSubjects", () => {
  it("accepts an identical subject", () => {
    expect(compareSubjects(base, { ...base })).toEqual([]);
  });

  it("detects each mismatch", () => {
    expect(compareSubjects(base, { ...base, commit: "d".repeat(40) })).toContain("commit");
    expect(compareSubjects(base, { ...base, treeHash: "d".repeat(40) })).toContain("treeHash");
    expect(compareSubjects(base, { ...base, dirty: true })).toContain("dirty");
    expect(compareSubjects(base, { ...base, configDigest: "d".repeat(64) })).toContain(
      "configDigest",
    );
  });

  it("detects a changed worktree diff digest", () => {
    const dirty = { ...base, dirty: true, worktreeDiffDigest: "e".repeat(64) };
    expect(compareSubjects(dirty, { ...dirty, worktreeDiffDigest: "f".repeat(64) })).toContain(
      "worktreeDiffDigest",
    );
  });
});
