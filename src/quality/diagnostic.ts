import { sha256 } from "../shared/hash.js";

export type DiagnosticSource =
  "biome" | "tsc" | "vitest" | "build" | "ci" | "review" | "hook" | "client";

export type DiagnosticClassification =
  | "format-only"
  | "mechanical-lint"
  | "semantic-lint"
  | "type-error"
  | "test-failure"
  | "build-failure"
  | "review-comment"
  | "security"
  | "flaky";

export interface DiagnosticEnvelope {
  schemaVersion: 1;
  id: string;
  source: DiagnosticSource;
  ruleId?: string;
  code?: string;
  severity: "info" | "warning" | "error" | "fatal";
  message: string;
  file?: string;
  range?: { start: number; end: number };
  fingerprint: string;
  fix?: { available: boolean; unsafe?: boolean };
  occurrence: { count: number; firstSeenAt: string; lastSeenAt: string; sessions: string[] };
  recurrence: "new" | "recurring" | "resolved" | "unknown";
  classification: DiagnosticClassification;
}

export interface RawDiagnostic {
  source: DiagnosticSource;
  ruleId?: string;
  code?: string;
  severity: "info" | "warning" | "error" | "fatal";
  message: string;
  file?: string;
  range?: { start: number; end: number };
  fix?: { available: boolean; unsafe?: boolean };
}

const SECRET_HINT = /(secret|api[\s_-]?key|token|password|private[\s_-]?key)/i;

/** Normalizes volatile parts so equal problems share a fingerprint. */
export function normalizeMessage(message: string): string {
  return message
    .replace(/(?:[A-Za-z]:)?(?:[\\/][\w.@-]+)+\.[A-Za-z0-9]+/g, "<path>")
    .replace(/\b\d+\b/g, "<n>")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

export function normalizeFile(file: string | undefined, cwd: string): string | undefined {
  if (!file) return undefined;
  const normalized = file.replaceAll("\\", "/");
  const base = `${cwd.replaceAll("\\", "/").replace(/\/$/, "")}/`;
  return normalized.startsWith(base) ? normalized.slice(base.length) : normalized;
}

export function fingerprintOf(raw: RawDiagnostic, cwd = ""): string {
  return sha256(
    [
      raw.source,
      raw.ruleId ?? "",
      raw.code ?? "",
      normalizeMessage(raw.message),
      normalizeFile(raw.file, cwd) ?? "",
    ].join("|"),
  );
}

export function classify(raw: RawDiagnostic): DiagnosticClassification {
  if (SECRET_HINT.test(raw.ruleId ?? "") || SECRET_HINT.test(raw.message)) return "security";
  switch (raw.source) {
    case "biome":
      if (/format/i.test(raw.ruleId ?? "")) return "format-only";
      if (/organizeImports|useSorted/i.test(raw.ruleId ?? "")) return "mechanical-lint";
      return "semantic-lint";
    case "tsc":
      return "type-error";
    case "vitest":
      return "test-failure";
    case "build":
      return "build-failure";
    case "review":
      return "review-comment";
    default:
      return "semantic-lint";
  }
}

export interface Occurrence {
  count: number;
  firstSeenAt: string;
  lastSeenAt: string;
  sessions: string[];
  recurrence: DiagnosticEnvelope["recurrence"];
  outcomes: ("passed" | "failed")[];
}

export interface OccurrenceState {
  fingerprint: string;
  count: number;
  firstSeenAt: string;
  lastSeenAt: string;
  sessions: string[];
  outcomes: ("passed" | "failed")[];
}

/** Aggregates one occurrence into the existing state. */
export function aggregateOccurrence(
  previous: OccurrenceState | undefined,
  input: { fingerprint: string; sessionId: string; at: string; outcome?: "passed" | "failed" },
): OccurrenceState {
  const outcomes = [...(previous?.outcomes ?? [])];
  if (input.outcome) outcomes.push(input.outcome);
  const sessions = [...new Set([...(previous?.sessions ?? []), input.sessionId])];
  return {
    fingerprint: input.fingerprint,
    count: (previous?.count ?? 0) + 1,
    firstSeenAt: previous?.firstSeenAt ?? input.at,
    lastSeenAt: input.at,
    sessions,
    outcomes,
  };
}

export function recurrenceOf(state: OccurrenceState): DiagnosticEnvelope["recurrence"] {
  const distinct = new Set(state.outcomes);
  if (distinct.size > 1) return "unknown"; // alternating pass/fail: flaky candidate
  if (state.count === 1) return "new";
  return "recurring";
}

export function isFlakyCandidate(state: OccurrenceState): boolean {
  const distinct = new Set(state.outcomes);
  return distinct.size > 1 && state.outcomes.length >= 4;
}

/** Maps a classification to a learning outcome (null = do not learn). */
export function candidateKindFor(
  classification: DiagnosticClassification,
): "lesson" | "skill" | "regression_test_candidate" | "quality_rule_candidate" | null {
  switch (classification) {
    case "format-only":
    case "mechanical-lint":
      return null;
    case "semantic-lint":
      return "quality_rule_candidate";
    case "type-error":
    case "build-failure":
      return "lesson";
    case "test-failure":
      return "regression_test_candidate";
    case "security":
      return "lesson";
    case "review-comment":
      return "lesson";
    case "flaky":
      return null;
  }
}

/** Canonical protected control-plane paths (SEC-INV-016). */
export const PROTECTED_PATHS = [
  "biome.json",
  ".lefthook.yml",
  "tsconfig.json",
  "vitest.config.ts",
  "package.json",
  "schnee.config.json",
] as const;

/** Throws when a learning process tries to write a protected control-plane file. */
export function assertLearnerWritable(path: string): void {
  const normalized = path.replace(/^\.\//, "");
  const protectedPath = PROTECTED_PATHS.some(
    (item) => normalized === item || normalized.endsWith(`/${item}`),
  );
  if (
    protectedPath ||
    normalized.startsWith(".schnee/policies/") ||
    normalized.startsWith(".git/hooks/")
  ) {
    throw new Error(`learning process may not write control-plane path: ${path}`);
  }
}
