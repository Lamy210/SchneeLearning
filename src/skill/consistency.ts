import type { SkillVersionRecord } from "./record.js";

export type SkillConsistencyIssueKind =
  "dependency-cycle" | "missing-dependency" | "conflict" | "duplicate-name" | "duplicate-lineage";

export interface SkillConsistencyIssue {
  kind: SkillConsistencyIssueKind;
  /** Identifiers involved (skill ids, lineage ids or both), sorted. */
  ids: string[];
  detail: string;
}

/**
 * The subset of a skill record that consistency checking needs.
 * `requires` holds lineageIds (resolved to the Active version), while
 * `conflictsWith` holds skill ids (data-contracts.md §8).
 */
export type SkillGraphNode = Pick<
  SkillVersionRecord,
  "id" | "lineageId" | "name" | "requires" | "conflictsWith"
>;

export interface SkillConsistencyOptions {
  /** Records that would be loaded together (e.g. active, approved, in scope). */
  records: readonly SkillGraphNode[];
}

function compare(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * Iterative DFS over the lineage graph. One report per set of nodes in a
 * cycle (not a full simple-cycle enumeration): any report blocks the load.
 * Iterative so a very long requires chain cannot overflow the stack.
 */
function findCycles(edges: ReadonlyMap<string, readonly string[]>): SkillConsistencyIssue[] {
  const issues: SkillConsistencyIssue[] = [];
  const reported = new Set<string>();
  const state = new Map<string, "visiting" | "done">();
  for (const root of edges.keys()) {
    if (state.has(root)) continue;
    const stack: { node: string; next: number }[] = [{ node: root, next: 0 }];
    const position = new Map<string, number>([[root, 0]]);
    state.set(root, "visiting");
    while (stack.length > 0) {
      const frame = stack[stack.length - 1] as { node: string; next: number };
      const children = edges.get(frame.node) ?? [];
      if (frame.next >= children.length) {
        state.set(frame.node, "done");
        position.delete(frame.node);
        stack.pop();
        continue;
      }
      const child = children[frame.next] as string;
      frame.next += 1;
      if (!edges.has(child)) continue;
      const childState = state.get(child);
      if (childState === "visiting") {
        const start = position.get(child) ?? 0;
        const cycle = stack.slice(start).map((entry) => entry.node);
        const key = [...cycle].sort().join("\u0000");
        if (!reported.has(key)) {
          reported.add(key);
          issues.push({
            kind: "dependency-cycle",
            ids: [...cycle].sort(),
            detail: `requires cycle: ${[...cycle, child].join(" -> ")}`,
          });
        }
      } else if (childState !== "done") {
        state.set(child, "visiting");
        position.set(child, stack.length);
        stack.push({ node: child, next: 0 });
      }
    }
  }
  return issues;
}

/**
 * Checks a set of skills that would be loaded together (SKL-008, SKILL-015):
 * requires cycles, dependencies that are not in the set, declared conflicts,
 * duplicate names across lineages and several versions of one lineage. Returns
 * every issue; callers decide whether to refuse the load.
 */
export function checkSkillConsistency(options: SkillConsistencyOptions): SkillConsistencyIssue[] {
  const issues: SkillConsistencyIssue[] = [];
  const byId = new Map<string, SkillGraphNode>();
  for (const record of options.records) byId.set(record.id, record);

  const byLineage = new Map<string, SkillGraphNode[]>();
  for (const record of byId.values()) {
    const group = byLineage.get(record.lineageId) ?? [];
    group.push(record);
    byLineage.set(record.lineageId, group);
  }

  const lineages = [...byLineage.keys()].sort(compare);
  for (const lineage of lineages) {
    const group = byLineage.get(lineage) as SkillGraphNode[];
    if (group.length > 1) {
      issues.push({
        kind: "duplicate-lineage",
        ids: group.map((record) => record.id).sort(compare),
        detail: `${group.length} skills of lineage ${lineage} are in the set`,
      });
    }
  }

  const lineagesByName = new Map<string, Set<string>>();
  for (const record of byId.values()) {
    const set = lineagesByName.get(record.name) ?? new Set<string>();
    set.add(record.lineageId);
    lineagesByName.set(record.name, set);
  }
  for (const name of [...lineagesByName.keys()].sort(compare)) {
    const lineagesWithName = lineagesByName.get(name) as Set<string>;
    if (lineagesWithName.size > 1) {
      issues.push({
        kind: "duplicate-name",
        ids: [...byId.values()]
          .filter((record) => record.name === name)
          .map((record) => record.id)
          .sort(compare),
        detail: `name "${name}" is used by ${lineagesWithName.size} lineages`,
      });
    }
  }

  const edges = new Map<string, string[]>();
  for (const lineage of lineages) {
    const dependencies = new Set<string>();
    for (const record of byLineage.get(lineage) as SkillGraphNode[]) {
      for (const dependency of record.requires) dependencies.add(dependency);
    }
    edges.set(lineage, [...dependencies].sort(compare));
  }
  for (const lineage of lineages) {
    for (const dependency of edges.get(lineage) as string[]) {
      if (!byLineage.has(dependency)) {
        issues.push({
          kind: "missing-dependency",
          ids: [lineage, dependency].sort(compare),
          detail: `${lineage} requires ${dependency}, which is not in the set`,
        });
      }
    }
  }
  issues.push(...findCycles(edges));

  const reportedPairs = new Set<string>();
  const records = [...byId.values()].sort((left, right) => compare(left.id, right.id));
  for (const record of records) {
    for (const other of new Set(record.conflictsWith)) {
      if (other === record.id) {
        const key = `self:${record.id}`;
        if (!reportedPairs.has(key)) {
          reportedPairs.add(key);
          issues.push({
            kind: "conflict",
            ids: [record.id],
            detail: `${record.id} conflicts with itself`,
          });
        }
        continue;
      }
      if (!byId.has(other)) continue;
      const pair = [record.id, other].sort(compare) as [string, string];
      const key = pair.join("\u0000");
      if (reportedPairs.has(key)) continue;
      reportedPairs.add(key);
      issues.push({
        kind: "conflict",
        ids: pair,
        detail: `${pair[0]} conflicts with ${pair[1]}`,
      });
    }
  }

  return issues.sort(
    (left, right) =>
      compare(left.kind, right.kind) ||
      compare(left.ids.join("\u0000"), right.ids.join("\u0000")) ||
      compare(left.detail, right.detail),
  );
}
