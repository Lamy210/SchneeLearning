import { sha256 } from "../shared/hash.js";

/** Bumping this changes every episode key; old groups stay readable by version. */
export const EPISODE_GROUPING_VERSION = 1;

export interface EpisodeEvent {
  id: string;
  sessionId: string;
  type: string;
  occurredAt: string;
  taskKey?: string;
  files?: readonly string[];
  /** Event id that directly caused this event. */
  causalParentId?: string;
}

export interface LateEventDecision {
  eventId: string;
  decision: "attached" | "linked-new";
  reason: string;
  episodeKey: string;
  linkedEpisodeKey?: string;
}

export interface Episode {
  episodeKey: string;
  groupingVersion: number;
  eventIds: string[];
  sessionIds: string[];
  taskKeys: string[];
  files: string[];
  startedAt: string;
  endedAt: string;
  /** True when the time window has passed relative to `now`. */
  closed: boolean;
  lateDecisions: LateEventDecision[];
}

export interface GroupEpisodesOptions {
  /** Events closer than this (in the same session/task/file) join one episode. */
  windowMs?: number;
  /** A late event within window+grace still attaches; beyond that it starts a linked episode. */
  lateGraceMs?: number;
  /** ISO timestamp used to mark episodes closed. */
  now?: string;
}

const DEFAULT_WINDOW_MS = 30 * 60 * 1000;
const DEFAULT_GRACE_MS = 5 * 60 * 1000;

function time(value: string): number {
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) throw new Error(`invalid timestamp: ${value}`);
  return ms;
}

interface MutableEpisode {
  key: string;
  events: EpisodeEvent[];
  sessions: Set<string>;
  tasks: Set<string>;
  files: Set<string>;
  startedMs: number;
  endedMs: number;
  lateDecisions: LateEventDecision[];
}

function episodeKeyFor(seed: EpisodeEvent): string {
  return `ep_${sha256(`v${EPISODE_GROUPING_VERSION}:${seed.id}`).slice(0, 32)}`;
}

function identityOverlap(episode: MutableEpisode, event: EpisodeEvent): number {
  let shared = episode.sessions.has(event.sessionId) ? 1 : 0;
  if (event.taskKey && episode.tasks.has(event.taskKey)) shared += 2;
  for (const file of event.files ?? []) if (episode.files.has(file)) shared += 1;
  return shared;
}

function merge(episode: MutableEpisode, event: EpisodeEvent, occurredMs: number): void {
  episode.events.push(event);
  episode.sessions.add(event.sessionId);
  if (event.taskKey) episode.tasks.add(event.taskKey);
  for (const file of event.files ?? []) episode.files.add(file);
  episode.startedMs = Math.min(episode.startedMs, occurredMs);
  episode.endedMs = Math.max(episode.endedMs, occurredMs);
}

/**
 * Groups events into Episodes (docs/specifications/learning-engine.md, LEARN-080).
 * Deterministic: input order is irrelevant; the key is derived from the seed event.
 */
export function groupEpisodes(
  events: readonly EpisodeEvent[],
  options: GroupEpisodesOptions = {},
): Episode[] {
  const windowMs = options.windowMs ?? DEFAULT_WINDOW_MS;
  const graceMs = options.lateGraceMs ?? DEFAULT_GRACE_MS;
  const nowMs = options.now === undefined ? undefined : time(options.now);
  const sorted = [...events].sort((a, b) => {
    const delta = time(a.occurredAt) - time(b.occurredAt);
    return delta !== 0 ? delta : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });

  const episodes: MutableEpisode[] = [];
  const byEventId = new Map<string, MutableEpisode>();

  for (const event of sorted) {
    const occurredMs = time(event.occurredAt);
    const causal = event.causalParentId ? byEventId.get(event.causalParentId) : undefined;

    const matches = episodes
      .filter((episode) => identityOverlap(episode, event) > 0)
      .map((episode) => ({
        episode,
        shared: identityOverlap(episode, event),
        gapMs: occurredMs - episode.endedMs,
      }))
      .sort((a, b) => {
        if (b.shared !== a.shared) return b.shared - a.shared;
        if (b.episode.endedMs !== a.episode.endedMs) return b.episode.endedMs - a.episode.endedMs;
        return a.episode.key < b.episode.key ? -1 : 1;
      });

    const nearest = matches[0];
    if (causal) {
      merge(causal, event, occurredMs);
      byEventId.set(event.id, causal);
      if (occurredMs - causal.endedMs > windowMs) {
        causal.lateDecisions.push({
          eventId: event.id,
          decision: "attached",
          reason: "causal-chain",
          episodeKey: causal.key,
        });
      }
      continue;
    }

    if (nearest && nearest.gapMs <= windowMs) {
      merge(nearest.episode, event, occurredMs);
      byEventId.set(event.id, nearest.episode);
      continue;
    }

    if (nearest && nearest.gapMs <= windowMs + graceMs) {
      merge(nearest.episode, event, occurredMs);
      byEventId.set(event.id, nearest.episode);
      nearest.episode.lateDecisions.push({
        eventId: event.id,
        decision: "attached",
        reason: `late within grace (${nearest.gapMs}ms)`,
        episodeKey: nearest.episode.key,
      });
      continue;
    }

    const key = episodeKeyFor(event);
    const created: MutableEpisode = {
      key,
      events: [],
      sessions: new Set(),
      tasks: new Set(),
      files: new Set(),
      startedMs: occurredMs,
      endedMs: occurredMs,
      lateDecisions: [],
    };
    merge(created, event, occurredMs);
    if (nearest) {
      created.lateDecisions.push({
        eventId: event.id,
        decision: "linked-new",
        reason: `late beyond grace (${nearest.gapMs}ms)`,
        episodeKey: created.key,
        linkedEpisodeKey: nearest.episode.key,
      });
    }
    episodes.push(created);
    byEventId.set(event.id, created);
  }

  return episodes
    .map((episode) => ({
      episodeKey: episode.key,
      groupingVersion: EPISODE_GROUPING_VERSION,
      eventIds: episode.events.map((event) => event.id),
      sessionIds: [...episode.sessions].sort(),
      taskKeys: [...episode.tasks].sort(),
      files: [...episode.files].sort(),
      startedAt: new Date(episode.startedMs).toISOString(),
      endedAt: new Date(episode.endedMs).toISOString(),
      closed: nowMs !== undefined && episode.endedMs + windowMs < nowMs,
      lateDecisions: episode.lateDecisions,
    }))
    .sort((a, b) => {
      const delta = Date.parse(a.startedAt) - Date.parse(b.startedAt);
      return delta !== 0 ? delta : a.episodeKey < b.episodeKey ? -1 : 1;
    });
}

export interface WorkOutcomeInput {
  diff?: { changedFiles: readonly string[] };
  tests?: readonly { status: "passed" | "failed" | "skipped" | "unknown"; summary?: string }[];
  build?: "passed" | "failed" | "unknown";
  review?: "none" | "requested" | "approved" | "changes_requested";
}

export interface OutcomeEvidence {
  source: "diff" | "test" | "build" | "review";
  status: string;
  detail?: string;
}

export interface WorkOutcome {
  kind: "improved" | "regressed" | "unchanged" | "unknown";
  evidence: OutcomeEvidence[];
  /**
   * Outcomes bound what may be claimed, never prove that a learned statement
   * is correct (LEARN-081).
   */
  limitedEvidence: true;
  coveredByTests: boolean;
}

/**
 * Records the observed outcome of an episode. A passing test is evidence with
 * limits; it is never proof of correctness.
 */
export function analyzeOutcome(input: WorkOutcomeInput): WorkOutcome {
  const evidence: OutcomeEvidence[] = [];
  const changed = input.diff?.changedFiles ?? [];
  if (input.diff) {
    evidence.push({
      source: "diff",
      status: changed.length > 0 ? "changed" : "empty",
      detail: `${changed.length} file(s)`,
    });
  }
  for (const test of input.tests ?? []) {
    evidence.push({
      source: "test",
      status: test.status,
      ...(test.summary ? { detail: test.summary } : {}),
    });
  }
  if (input.build) evidence.push({ source: "build", status: input.build });
  if (input.review) evidence.push({ source: "review", status: input.review });

  const tests = input.tests ?? [];
  const coveredByTests =
    tests.length > 0 && tests.every((test) => test.status === "passed") && changed.length > 0;
  const failed =
    tests.some((test) => test.status === "failed") ||
    input.build === "failed" ||
    input.review === "changes_requested";
  const passed =
    tests.length > 0 && tests.every((test) => test.status === "passed") && input.build !== "failed";

  let kind: WorkOutcome["kind"];
  if (failed) kind = "regressed";
  else if (passed && changed.length > 0) kind = "improved";
  else if (passed) kind = "unchanged";
  else kind = "unknown";

  return { kind, evidence, limitedEvidence: true, coveredByTests };
}
