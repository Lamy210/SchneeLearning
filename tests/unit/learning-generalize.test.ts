import { describe, expect, it } from "vitest";
import {
  buildGeneralizationBasis,
  computeMinimalScope,
  requiresR2Escalation,
} from "../../src/learning/generalize.js";
import type { ScopeRef } from "../../src/shared/config.js";

const ORG = "TestOrg";
const REPO = "TestRepo";

describe("computeMinimalScope (LEARN-084)", () => {
  it("returns repository scope when no evidence files", () => {
    const scope = computeMinimalScope([], ORG, REPO);
    expect(scope).toEqual({ level: "repository", orgId: ORG, repoId: REPO });
  });

  it("returns component scope for single-component files", () => {
    const files = ["src/learning/a.ts", "src/learning/b.ts"];
    const scope = computeMinimalScope(files, ORG, REPO);
    expect(scope).toEqual({
      level: "component",
      orgId: ORG,
      repoId: REPO,
      component: "src",
    });
  });

  it("returns repository scope for cross-component files", () => {
    const files = ["src/learning/a.ts", "tests/unit/b.test.ts"];
    const scope = computeMinimalScope(files, ORG, REPO);
    expect(scope).toEqual({ level: "repository", orgId: ORG, repoId: REPO });
  });

  it("treats root-level files as their own component", () => {
    const files = ["README.md"];
    const scope = computeMinimalScope(files, ORG, REPO);
    expect(scope).toEqual({
      level: "component",
      orgId: ORG,
      repoId: REPO,
      component: "README.md",
    });
  });

  it("handles mixed root and nested files as repository", () => {
    const files = ["README.md", "src/index.ts"];
    const scope = computeMinimalScope(files, ORG, REPO);
    expect(scope).toEqual({ level: "repository", orgId: ORG, repoId: REPO });
  });
});

describe("buildGeneralizationBasis", () => {
  it("describes component scope basis", () => {
    const scope: ScopeRef = {
      level: "component",
      orgId: ORG,
      repoId: REPO,
      component: "src",
    };
    const basis = buildGeneralizationBasis(scope, 3);
    expect(basis).toContain("component");
    expect(basis).toContain("src");
    expect(basis).toContain("3");
  });

  it("describes repository scope basis", () => {
    const scope: ScopeRef = { level: "repository", orgId: ORG, repoId: REPO };
    const basis = buildGeneralizationBasis(scope, 5);
    expect(basis).toContain("multiple components");
    expect(basis).toContain("5");
  });
});

describe("requiresR2Escalation (LEARN-084)", () => {
  const component: ScopeRef = {
    level: "component",
    orgId: ORG,
    repoId: REPO,
    component: "src",
  };
  const repository: ScopeRef = { level: "repository", orgId: ORG, repoId: REPO };
  const organization: ScopeRef = { level: "organization", orgId: ORG };

  it("component → repository requires R2", () => {
    expect(requiresR2Escalation(component, repository)).toBe(true);
  });

  it("any → organization requires R2", () => {
    expect(requiresR2Escalation(repository, organization)).toBe(true);
    expect(requiresR2Escalation(component, organization)).toBe(true);
  });

  it("same scope does not require R2", () => {
    expect(requiresR2Escalation(repository, repository)).toBe(false);
    expect(requiresR2Escalation(component, component)).toBe(false);
  });

  it("component → component does not require R2", () => {
    const other: ScopeRef = {
      level: "component",
      orgId: ORG,
      repoId: REPO,
      component: "tests",
    };
    expect(requiresR2Escalation(component, other)).toBe(false);
  });
});
