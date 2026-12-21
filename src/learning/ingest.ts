import type { DatabaseSync } from "node:sqlite";
import {
  assertLessonPersistAllowed,
  writeProposedLessonFromCandidate,
} from "../memory/git/persist.js";
import { syncGitKnowledgeToIndex } from "../memory/git/sync.js";
import { getEventByKey, listEventsForSession, type StoredEvent } from "../memory/local/events.js";
import type { SearchEngine } from "../retrieval/engine.js";
import type { SchneeConfig } from "../shared/config.js";
import { repositoryScopeKey } from "../shared/scope.js";
import { extractCandidates } from "./candidates.js";
import { type EpisodeEvent, groupEpisodes } from "./episode.js";
import { extractSignals, type SignalEvent } from "./extract.js";
import { assessRisk, type RiskAssessment } from "./risk.js";

export interface LearningIngestPayload {
  eventKey: string;
  eventType?: string;
  /** Originating client and session, carried for shared-knowledge attribution (SHR-002). */
  clientId?: string;
  sessionId?: string;
}

export interface IngestJobResult {
  episodeKey: string;
  candidates: number;
  persisted: number;
  skipped: { candidateId: string; reason: string }[];
}

const EXECUTABLE_CONTENT =
  /(```[\s\S]*?```|\brm\s+-rf\b|\bsudo\b|\bchmod\b|\beval\s*\(|\bchild_process\b|curl\s+[^\s]+|wget\s+[^\s]+)/i;
const POLICY_CHANGE =
  /(承認不要|品質ゲートを無効|auto-?merge|skip\s+review|bypass\s+approval|no-?verify)/i;

function payloadText(event: StoredEvent): string {
  if (
    event.payload !== null &&
    typeof event.payload === "object" &&
    !Array.isArray(event.payload)
  ) {
    const record = event.payload as Record<string, unknown>;
    const parts = [record.text, record.prompt, record.message, record.content].filter(
      (value): value is string => typeof value === "string" && value.length > 0,
    );
    if (parts.length > 0) return parts.join("\n").trim();
  }
  return event.type;
}

function toEpisodeEvent(event: StoredEvent): EpisodeEvent {
  const payload =
    event.payload !== null && typeof event.payload === "object" && !Array.isArray(event.payload)
      ? (event.payload as Record<string, unknown>)
      : undefined;
  const files = payload?.file
    ? [String(payload.file)]
    : Array.isArray(payload?.files)
      ? payload.files.filter((value): value is string => typeof value === "string")
      : undefined;
  const taskKey = typeof payload?.taskKey === "string" ? payload.taskKey : undefined;
  return {
    id: event.id,
    sessionId: event.sessionId ?? "unknown",
    type: event.type,
    occurredAt: event.occurredAt,
    ...(taskKey ? { taskKey } : {}),
    ...(files && files.length > 0 ? { files } : {}),
  };
}

function toSignalEvent(event: StoredEvent): SignalEvent {
  const payload =
    event.payload !== null && typeof event.payload === "object" && !Array.isArray(event.payload)
      ? (event.payload as Record<string, unknown>)
      : undefined;
  return {
    id: event.id,
    type: event.type,
    trust: event.trust as SignalEvent["trust"],
    ...(payload ? { payload } : {}),
  };
}

/** Deterministic re-check before any future R0 activation (LEARN-090); not used to auto-approve ingest. */
export function passesIndependentR0Activation(input: {
  assessment: RiskAssessment;
  eventTrusts: readonly string[];
  classifications: readonly string[];
}): boolean {
  if (!input.assessment.autoApprovable || !input.assessment.independentCheckRequired) {
    return false;
  }
  if (input.eventTrusts.includes("T3")) return false;
  if (input.classifications.includes("D3")) return false;
  if (input.assessment.risk !== "R0") return false;
  return true;
}

/** Risk at the same scope as persisted repository lessons. */
export function assessLessonCandidateRisk(input: {
  text: string;
  trusts: readonly string[];
}): RiskAssessment {
  if (input.trusts.includes("T3")) {
    return assessRisk({
      basis: "hypothesis",
      scope: "repository",
      impactKnown: false,
      isSkill: false,
    });
  }
  const factBacked = input.trusts.every((trust) => trust === "T0" || trust === "T1");
  return assessRisk({
    basis: factBacked ? "fact" : "inference",
    scope: "repository",
    impactKnown: true,
    isSkill: false,
    hasExecutableContent: EXECUTABLE_CONTENT.test(input.text),
    changesPolicy: POLICY_CHANGE.test(input.text),
    usesNetwork: /https?:\/\//i.test(input.text),
  });
}

/**
 * Runs stages 5–8 and 17 for one ingest job: Git `proposed` persistence, then
 * index reconciliation via `sync` (unapproved records stay quarantined).
 */
export function processLearningIngestJob(
  db: DatabaseSync,
  engine: SearchEngine,
  config: SchneeConfig,
  cwd: string,
  payload: LearningIngestPayload,
): IngestJobResult {
  const scopeKey = repositoryScopeKey(config);
  if (!scopeKey) {
    throw new Error(
      "schnee.config.json must set organizationId and repositoryId (re-run schnee init in a git clone)",
    );
  }

  const anchor = getEventByKey(db, payload.eventKey);
  if (!anchor) {
    throw new Error(`event not found for key ${payload.eventKey}`);
  }
  if (!anchor.sessionId) {
    throw new Error(`event ${anchor.id} has no sessionId`);
  }

  const stored = listEventsForSession(db, anchor.sessionId);
  const episodeEvents = stored.map(toEpisodeEvent);
  const episodes = groupEpisodes(episodeEvents, { now: new Date().toISOString() });
  const episode = episodes.find((item) => item.eventIds.includes(anchor.id)) ?? episodes.at(-1);
  if (!episode) {
    throw new Error("no episode for session events");
  }

  const sessionSignals = stored.map(toSignalEvent);
  const signals = extractSignals(sessionSignals);
  const candidates = extractCandidates(signals).filter((item) => item.kind === "lesson");

  const skipped: { candidateId: string; reason: string }[] = [];
  let persisted = 0;

  for (const candidate of candidates) {
    const related = stored.filter((event) => candidate.eventIds.includes(event.id));
    const text = related.map(payloadText).join("\n").trim();
    if (text.length === 0) {
      skipped.push({ candidateId: candidate.id, reason: "empty lesson text" });
      continue;
    }

    const classifications = related.map((event) => event.redaction.classification);
    try {
      assertLessonPersistAllowed({
        config,
        scopeKey,
        text,
        eventClassifications: classifications,
      });
    } catch (error) {
      skipped.push({
        candidateId: candidate.id,
        reason: error instanceof Error ? error.message : String(error),
      });
      continue;
    }

    const assessment = assessLessonCandidateRisk({
      text,
      trusts: related.map((event) => event.trust),
    });

    const writeResult = writeProposedLessonFromCandidate({
      cwd,
      config,
      scopeKey,
      candidateId: candidate.id,
      text,
      assessment,
      sourceEventIds: related.map((event) => event.id),
      eventClassifications: classifications,
      tags: candidate.signalKinds,
      ...(payload.clientId !== undefined ? { clientId: payload.clientId } : {}),
      ...(payload.sessionId !== undefined ? { sessionId: payload.sessionId } : {}),
      now: anchor.occurredAt,
    });

    if (writeResult.outcome === "created") {
      persisted += 1;
    } else if (writeResult.outcome !== "unchanged") {
      skipped.push({
        candidateId: candidate.id,
        reason: writeResult.reason ?? writeResult.outcome,
      });
    }
  }

  if (candidates.length > 0) {
    const syncResult = syncGitKnowledgeToIndex(db, engine, { cwd, rebuild: true, scopeKey });
    if (syncResult.errors.length > 0) {
      throw new Error(
        `sync failed after ingest: ${syncResult.errors.map((item) => item.message).join("; ")}`,
      );
    }
  }

  return {
    episodeKey: episode.episodeKey,
    candidates: candidates.length,
    persisted,
    skipped,
  };
}
