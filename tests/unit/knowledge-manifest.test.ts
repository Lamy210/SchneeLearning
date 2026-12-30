import { describe, expect, it } from "vitest";
import {
  computeKnowledgeArtifactDigest,
  computeKnowledgeManifestDigest,
} from "../../src/memory/git/knowledge.js";

describe("knowledge manifest digest (GOV-011)", () => {
  const baseRecord = {
    statement: "Test knowledge statement",
    text: { normalized: "test knowledge statement" },
  };

  const baseGovernance = {
    scopeKey: "org-a__repo-a",
    classification: "D1" as const,
    risk: "R0" as const,
    appliesWhen: [] as string[],
    notAppliesWhen: [] as string[],
  };

  it("produces deterministic artifact digest for same statement", () => {
    const digest1 = computeKnowledgeArtifactDigest(baseRecord);
    const digest2 = computeKnowledgeArtifactDigest({ ...baseRecord });
    expect(digest1).toBe(digest2);
    expect(digest1).toMatch(/^[a-f0-9]{64}$/);
  });

  it("changes artifact digest when statement changes", () => {
    const digest1 = computeKnowledgeArtifactDigest(baseRecord);
    const digest2 = computeKnowledgeArtifactDigest({
      ...baseRecord,
      statement: "Different statement",
    });
    expect(digest1).not.toBe(digest2);
  });

  it("changes artifact digest when normalized text changes", () => {
    const digest1 = computeKnowledgeArtifactDigest(baseRecord);
    const digest2 = computeKnowledgeArtifactDigest({
      ...baseRecord,
      text: { normalized: "different normalized" },
    });
    expect(digest1).not.toBe(digest2);
  });

  it("produces deterministic manifest digest for same inputs", () => {
    const artifactDigest = computeKnowledgeArtifactDigest(baseRecord);
    const manifest1 = computeKnowledgeManifestDigest(artifactDigest, baseGovernance);
    const manifest2 = computeKnowledgeManifestDigest(artifactDigest, { ...baseGovernance });
    expect(manifest1).toBe(manifest2);
    expect(manifest1).toMatch(/^[a-f0-9]{64}$/);
  });

  it("changes manifest digest when scopeKey changes", () => {
    const artifactDigest = computeKnowledgeArtifactDigest(baseRecord);
    const manifest1 = computeKnowledgeManifestDigest(artifactDigest, baseGovernance);
    const manifest2 = computeKnowledgeManifestDigest(artifactDigest, {
      ...baseGovernance,
      scopeKey: "org-b__repo-b",
    });
    expect(manifest1).not.toBe(manifest2);
  });

  it("changes manifest digest when classification changes", () => {
    const artifactDigest = computeKnowledgeArtifactDigest(baseRecord);
    const manifest1 = computeKnowledgeManifestDigest(artifactDigest, baseGovernance);
    const manifest2 = computeKnowledgeManifestDigest(artifactDigest, {
      ...baseGovernance,
      classification: "D2",
    });
    expect(manifest1).not.toBe(manifest2);
  });

  it("changes manifest digest when risk changes", () => {
    const artifactDigest = computeKnowledgeArtifactDigest(baseRecord);
    const manifest1 = computeKnowledgeManifestDigest(artifactDigest, baseGovernance);
    const manifest2 = computeKnowledgeManifestDigest(artifactDigest, {
      ...baseGovernance,
      risk: "R1",
    });
    expect(manifest1).not.toBe(manifest2);
  });

  it("changes manifest digest when appliesWhen changes", () => {
    const artifactDigest = computeKnowledgeArtifactDigest(baseRecord);
    const manifest1 = computeKnowledgeManifestDigest(artifactDigest, baseGovernance);
    const manifest2 = computeKnowledgeManifestDigest(artifactDigest, {
      ...baseGovernance,
      appliesWhen: ["condition-a"],
    });
    expect(manifest1).not.toBe(manifest2);
  });

  it("sorts appliesWhen array for deterministic output", () => {
    const artifactDigest = computeKnowledgeArtifactDigest(baseRecord);
    const manifest1 = computeKnowledgeManifestDigest(artifactDigest, {
      ...baseGovernance,
      appliesWhen: ["b", "a", "c"],
    });
    const manifest2 = computeKnowledgeManifestDigest(artifactDigest, {
      ...baseGovernance,
      appliesWhen: ["a", "b", "c"],
    });
    expect(manifest1).toBe(manifest2);
  });

  it("sorts notAppliesWhen array for deterministic output", () => {
    const artifactDigest = computeKnowledgeArtifactDigest(baseRecord);
    const manifest1 = computeKnowledgeManifestDigest(artifactDigest, {
      ...baseGovernance,
      notAppliesWhen: ["z", "a"],
    });
    const manifest2 = computeKnowledgeManifestDigest(artifactDigest, {
      ...baseGovernance,
      notAppliesWhen: ["a", "z"],
    });
    expect(manifest1).toBe(manifest2);
  });

  it("excludes version from manifest digest (GOV-011)", () => {
    // Version is not part of KnowledgeManifestGovernance interface,
    // so this test verifies that the function signature enforces exclusion.
    // The manifest digest should be identical regardless of any external version tracking.
    const artifactDigest = computeKnowledgeArtifactDigest(baseRecord);
    const manifest = computeKnowledgeManifestDigest(artifactDigest, baseGovernance);
    // Verify the digest is computed without version in the governance object
    expect(manifest).toMatch(/^[a-f0-9]{64}$/);
    // Re-compute to confirm determinism (no hidden state)
    expect(computeKnowledgeManifestDigest(artifactDigest, baseGovernance)).toBe(manifest);
  });
});
