import type { SkillVersionRecord } from "./record.js";

export type SkillConsistencyIssueKind =
  "dependency-cycle" | "missing-dependency" | "conflict" | "duplicate-name";

export interface SkillConsistencyIssue {
  kind: SkillConsistencyIssueKind;
  /** Skill ids (or a name) involved, sorted for stable output. */
  ids: string[];
  detail: string;
}

/** The subset of a skill record that consistency checking needs. */
export type SkillGraphNode = Pick<SkillVersionRecord, "id" | "name" | "requires" | "conflictsWith">;

export interface SkillConsistencyOptions {
  /** Records that would be loaded together (e.g. active, approved, in scope). */
  records: readonly SkillGraphNode[];
}

function findCycles(byId: ReadonlyMap<string, SkillGraphNode>): SkillConsistencyIssue[] {
  const issues: SkillConsistencyIssue[] = [];
  const seen = new Set<string>();
  const state = new Map<string, "visiting" | "done">();
  const stack: string[] = [];

  const visit = (id: string): void => {
    const node = byId.get(id);
    if (!node) return;
    const current = state.get(id);
    if (current === "done") return;
    if (current === "visiting") {
      const start = stack.indexOf(id);
      const cycle = stack.slice(start);
      const key = [...cycle].sort().join("\u0000");
      if (!seen.has(key)) {
        seen.add(key);
        issues.push({
          kind: "dependency-cycle",
          ids: [...cycle].sort(),
          detail: `requires cycle: ${[...cycle, id].join(" -> ")}`,
        });
      }
      return;
    }
    state.set(id, "visiting");
    stack.push(id);
    for (const dependency of node.requires) visit(dependency);
    stack.pop();
    state.set(id, "done");
  };

  for (const id of byId.keys()) visit(id);
  return issues;
}

/**
 * Checks a set of skills that would be loaded together (SKILL-050): requires
 * cycles, dependencies that are not in the set, declared conflicts and
 * duplicate names across lineages. Returns every issue; callers decide whether
 * to refuse the load.
 */
export function checkSkillConsistency(options: SkillConsistencyOptions): SkillConsistencyIssue[] {
  const byId = new Map<string, SkillGraphNode>();
  for (const record of options.records) byId.set(record.id, record);
  const issues: SkillConsistencyIssue[] = [];

  const byName = new Map<string, string[]>();
  for (const record of byId.values()) {
    const ids = byName.get(record.name) ?? [];
    ids.push(record.id);
    byName.set(record.name, ids);
  }
  for (const [name, ids] of [...byName.entries()].sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  )) {
    if (ids.length > 1) {
      issues.push({
        kind: "duplicate-name",
        ids: [...ids].sort(),
        detail: `name "${name}" is used by ${ids.length} skills`,
      });
    }
  }

  for (const record of byId.values()) {
    for (const dependency of record.requires) {
      if (!byId.has(dependency)) {
        issues.push({
          kind: "missing-dependency",
          ids: [record.id, dependency],
          detail: `${record.id} requires ${dependency}, which is not in the set`,
        });
      }
    }
    for (const other of record.conflictsWith) {
      // Report each unordered pair once.
      if (byId.has(other) && record.id < other) {
        issues.push({
          kind: "conflict",
          ids: [record.id, other].sort(),
          detail: `${record.id} conflicts with ${other}`,
        });
      }
    }
  }

  issues.push(...findCycles(byId));
  return issues;
}
