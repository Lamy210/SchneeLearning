import type { ScopeRef } from "../shared/config.js";

export type FeedbackPersistence = "transient" | "persistent" | "explicit-override";
export type FeedbackSource = "user" | "review" | "test" | "external";

export interface FeedbackSignal {
  id: string;
  source: FeedbackSource;
  trust: "T0" | "T1" | "T2" | "T3";
  text: string;
  /** The knowledge record this feedback explicitly names, if any. */
  targetKnowledgeId?: string;
  /** Independent evidence groups (LEARN-091); copies count once. */
  evidenceGroups?: number;
  createdAt: string;
}

export interface FeedbackClassification {
  persistence: FeedbackPersistence;
  scopeSuggestion: ScopeRef["level"];
  expiresAt?: string;
  requiresReview: boolean;
  riskReevaluationRequired: boolean;
  reasons: string[];
}

export interface ClassifyOptions {
  now?: string;
  /** Lifetime of session-scoped constraints. */
  transientTtlMs?: number;
}

const TRANSIENT =
  /(このタスクだけ|今回だけ|一時的|ひとまず|for this task|this time only|just this once|temporarily)/i;
const PERSISTENT =
  /(今後は|これからは|常に|必ず|いつも|ルールとして|from now on|always|never|as a rule|going forward)/i;
const PREFERENCE = /(好み|好き|好んで|prefer|i like|i'd rather)/i;
const OVERRIDE =
  /(ではなく|じゃなく|上書き|取り消して|instead of|override|replace the (?:previous|old))/i;
const GLOBAL_ASK =
  /(グローバル|全リポジトリ|組織全体|すべてのリポジトリ|global|org-?wide|all repositor)/i;
const FILE_HINT = /(?:[A-Za-z0-9_.-]+\/)+[A-Za-z0-9_.-]+\.(?:ts|tsx|js|jsx|json|md|py|go|rs|sql)/;

export function normalizeFeedbackText(text: string): string {
  return text.normalize("NFKC").replace(/\s+/g, " ").trim();
}

function authorityFor(trust: FeedbackSignal["trust"]): number {
  return trust === "T0" ? 3 : trust === "T1" ? 2 : trust === "T2" ? 1 : 0;
}

/**
 * Classifies a correction by persistence and minimum scope (LEARN-060..063).
 * Ambiguity resolves to the smallest scope plus a review item; external
 * feedback is never auto-activated.
 */
export function classifyFeedback(
  signal: FeedbackSignal,
  options: ClassifyOptions = {},
): FeedbackClassification {
  const text = normalizeFeedbackText(signal.text);
  const nowMs = Date.parse(options.now ?? signal.createdAt);
  const ttl = options.transientTtlMs ?? 8 * 60 * 60 * 1000;
  const reasons: string[] = [];
  const evidence = signal.evidenceGroups ?? 1;
  const untrusted = authorityFor(signal.trust) <= 1;

  let persistence: FeedbackPersistence;
  let ambiguous = false;
  if (OVERRIDE.test(text) && signal.targetKnowledgeId) {
    persistence = "explicit-override";
    reasons.push("explicit override of a named record");
  } else if (TRANSIENT.test(text)) {
    persistence = "transient";
    reasons.push("task/session-scoped wording");
  } else if (PERSISTENT.test(text) || PREFERENCE.test(text)) {
    persistence = "persistent";
    reasons.push("policy/preference wording");
  } else {
    persistence = "transient";
    ambiguous = true;
    reasons.push("ambiguous persistence: minimum scope");
  }

  let requiresReview = untrusted || ambiguous || (OVERRIDE.test(text) && !signal.targetKnowledgeId);
  if (OVERRIDE.test(text) && !signal.targetKnowledgeId) {
    reasons.push("override target not identified");
  }
  if (untrusted) reasons.push(`source trust ${signal.trust}: review required`);
  if (
    PERSISTENT.test(text) &&
    !TRANSIENT.test(text) &&
    signal.source === "review" &&
    evidence < 2 &&
    !untrusted
  ) {
    requiresReview = true;
    reasons.push("single review comment");
  }

  let scopeSuggestion: ScopeRef["level"];
  if (persistence === "transient") scopeSuggestion = "session";
  else if (PREFERENCE.test(text)) scopeSuggestion = "personal";
  else if (FILE_HINT.test(text)) scopeSuggestion = "component";
  else scopeSuggestion = "repository";
  if (GLOBAL_ASK.test(text) && untrusted) {
    scopeSuggestion = "repository";
    reasons.push("global constraint request is capped for review");
  }

  const riskReevaluationRequired = evidence >= 2;
  if (riskReevaluationRequired) reasons.push(`${evidence} independent evidence groups`);

  const expiresAt = scopeSuggestion === "session" ? new Date(nowMs + ttl).toISOString() : undefined;
  return {
    persistence,
    scopeSuggestion,
    ...(expiresAt ? { expiresAt } : {}),
    requiresReview,
    riskReevaluationRequired,
    reasons,
  };
}

export interface FeedbackRecord {
  eventId: string;
  originalText: string;
  normalizedText: string;
  classification: FeedbackClassification;
  recordedAt: string;
}

/** Idempotent application of feedback events (LEARN-064). */
export class FeedbackLedger {
  private readonly records = new Map<string, FeedbackRecord>();

  apply(
    signal: FeedbackSignal,
    options: ClassifyOptions = {},
  ): { record: FeedbackRecord; replayed: boolean } {
    const existing = this.records.get(signal.id);
    if (existing) return { record: existing, replayed: true };
    const record: FeedbackRecord = {
      eventId: signal.id,
      originalText: signal.text,
      normalizedText: normalizeFeedbackText(signal.text),
      classification: classifyFeedback(signal, options),
      recordedAt: options.now ?? signal.createdAt,
    };
    this.records.set(signal.id, record);
    return { record, replayed: false };
  }

  get(eventId: string): FeedbackRecord | undefined {
    return this.records.get(eventId);
  }

  size(): number {
    return this.records.size;
  }
}

const SCOPE_AUTHORITY: Record<ScopeRef["level"], number> = {
  organization: 3,
  repository: 2,
  component: 2,
  personal: 1,
  session: 0,
};

const SCOPE_NARROWNESS: Record<ScopeRef["level"], number> = {
  session: 5,
  personal: 4,
  component: 3,
  repository: 2,
  organization: 1,
};

export interface FeedbackClaim {
  id: string;
  text: string;
  scopeLevel: ScopeRef["level"];
  /** Higher wins; defaults from the scope level. */
  authority?: number;
  createdAt: string;
  /** Set when this claim explicitly replaces another claim. */
  explicitOverrideOf?: string;
}

export interface ConflictResolution {
  winner: FeedbackClaim | undefined;
  /** Older versions kept in history by the caller. */
  superseded: string[];
  /** Kept side by side and routed to human review. */
  held: string[];
  reason: string;
}

function authority(claim: FeedbackClaim): number {
  return claim.authority ?? SCOPE_AUTHORITY[claim.scopeLevel];
}

/**
 * Resolution order (LEARN-065): explicit override, newest within the same
 * scope/authority, narrower scope only when policy allows, authority, then
 * hold for human review.
 */
export function resolveFeedbackConflicts(
  claims: readonly FeedbackClaim[],
  options: { allowNarrowerScope?: boolean } = {},
): ConflictResolution {
  if (claims.length === 0) {
    return { winner: undefined, superseded: [], held: [], reason: "no claims" };
  }
  const explicit = claims.find(
    (claim) =>
      claim.explicitOverrideOf !== undefined &&
      claims.some((target) => target.id === claim.explicitOverrideOf),
  );
  if (explicit && explicit.explicitOverrideOf !== undefined) {
    return {
      winner: explicit,
      superseded: [explicit.explicitOverrideOf],
      held: [],
      reason: "explicit override",
    };
  }

  let remaining: readonly FeedbackClaim[] = claims;
  if (options.allowNarrowerScope === true) {
    const narrowest = Math.max(...remaining.map((claim) => SCOPE_NARROWNESS[claim.scopeLevel]));
    const candidates = remaining.filter(
      (claim) => SCOPE_NARROWNESS[claim.scopeLevel] === narrowest,
    );
    if (candidates.length === 1) {
      const winner = candidates[0] as FeedbackClaim;
      return {
        winner,
        superseded: claims.filter((claim) => claim.id !== winner.id).map((claim) => claim.id),
        held: [],
        reason: "narrower scope (policy)",
      };
    }
    remaining = candidates;
  }

  const highest = Math.max(...remaining.map(authority));
  const top = remaining.filter((claim) => authority(claim) === highest);
  if (top.length === 1) {
    const winner = top[0] as FeedbackClaim;
    return {
      winner,
      superseded: claims.filter((claim) => claim.id !== winner.id).map((claim) => claim.id),
      held: [],
      reason: "highest authority",
    };
  }

  const newestMs = Math.max(...top.map((claim) => Date.parse(claim.createdAt)));
  const newest = top.filter((claim) => Date.parse(claim.createdAt) === newestMs);
  if (newest.length === 1) {
    const winner = newest[0] as FeedbackClaim;
    return {
      winner,
      superseded: claims.filter((claim) => claim.id !== winner.id).map((claim) => claim.id),
      held: [],
      reason: "most recent within scope/authority",
    };
  }
  return {
    winner: undefined,
    superseded: [],
    held: newest.map((claim) => claim.id),
    reason: "unresolved: human review",
  };
}
