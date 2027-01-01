/**
 * Scope minimization and generalization basis (LEARN-084).
 *
 * Generalization starts from the narrowest scope supported by evidence and
 * records the basis for any broader scope escalation.
 */
import type { ScopeRef } from "../shared/config.js";

/**
 * Compute the minimal scope that covers all evidence files.
 *
 * - All files in the same top-level directory → component scope
 * - Files across directories → repository scope
 * - No files → repository scope (safe default)
 *
 * Organization scope is never inferred; it requires explicit R2 approval.
 */
export function computeMinimalScope(
  evidenceFiles: readonly string[],
  orgId: string,
  repoId: string,
): ScopeRef {
  if (evidenceFiles.length === 0) {
    return { level: "repository", orgId, repoId };
  }

  const components = new Set<string>();
  for (const file of evidenceFiles) {
    // Top-level directory is the component boundary
    const slashIndex = file.indexOf("/");
    if (slashIndex > 0) {
      components.add(file.slice(0, slashIndex));
    } else {
      // Root-level file: treat as its own component
      components.add(file);
    }
  }

  if (components.size === 1) {
    const component = [...components][0];
    if (component !== undefined) {
      return { level: "component", orgId, repoId, component };
    }
  }

  return { level: "repository", orgId, repoId };
}

/**
 * Build a human-readable explanation of why this scope was chosen.
 */
export function buildGeneralizationBasis(scope: ScopeRef, evidenceCount: number): string {
  if (scope.level === "component") {
    return `based on ${evidenceCount} evidence item(s) within component "${scope.component}"`;
  }
  if (scope.level === "repository") {
    return `based on ${evidenceCount} evidence item(s) spanning multiple components`;
  }
  return `scope ${scope.level}`;
}

/**
 * Whether escalating from currentScope to targetScope requires R2 approval
 * (LEARN-084: repository-wide or organization scope escalation).
 */
export function requiresR2Escalation(currentScope: ScopeRef, targetScope: ScopeRef): boolean {
  const rank: Record<ScopeRef["level"], number> = {
    session: 0,
    personal: 1,
    component: 2,
    repository: 3,
    organization: 4,
  };
  const currentRank = rank[currentScope.level] ?? 0;
  const targetRank = rank[targetScope.level] ?? 0;

  // Escalation to repository or organization always requires R2
  if (targetScope.level === "organization") return true;
  if (targetScope.level === "repository" && currentScope.level === "component") {
    return true;
  }

  // Any upward jump beyond one level
  return targetRank > currentRank + 1;
}
