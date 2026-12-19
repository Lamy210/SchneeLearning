import type { AppendEventInput } from "../../memory/local/events.js";
import { canonicalJson, sha256 } from "../../shared/hash.js";
import type { RedactionReport } from "../../shared/schemas.js";
import { scrubPayload } from "../../shared/scrub.js";

/** Trust per event type (docs/specifications/learning-engine.md); the core re-derives it. */
export const EVENT_TRUST: Record<string, AppendEventInput["trust"]> = {
  "prompt.submitted": "T1",
  "tool.completed": "T1",
  "tool.failed": "T1",
  "file.changed": "T1",
  "agent.response": "T2",
  "subagent.result": "T2",
  "session.started": "T2",
  "session.ended": "T2",
};

export const BASE_REDACTION: RedactionReport = {
  applied: false,
  detectors: [],
  fields: [],
  classification: "D1",
};

export interface CommonEventInput {
  type: string;
  client: "claude-code" | "opencode" | "codex" | "paperclip";
  clientInstanceId?: string;
  sessionId?: string;
  scopeKey: string;
  occurredAt: string;
  externalId?: string;
  payload: Record<string, unknown>;
  redaction?: RedactionReport;
}

/**
 * Builds the client-neutral event shape shared by every adapter
 * (CLNT-UC-006). Client-specific fields stay inside the adapter; secrets are
 * scrubbed at the boundary and recorded in the redaction report.
 */
export function buildCommonEvent(input: CommonEventInput): AppendEventInput {
  const scrubbed = scrubPayload(input.payload);
  const base = input.redaction ?? BASE_REDACTION;
  const redaction: RedactionReport = scrubbed.applied
    ? {
        ...base,
        applied: true,
        detectors: [...new Set([...base.detectors, "adapter-secret-scrub"])],
      }
    : base;
  return {
    type: input.type,
    source: {
      client: input.client,
      ...(input.clientInstanceId ? { clientInstanceId: input.clientInstanceId } : {}),
    },
    ...(input.sessionId ? { sessionId: input.sessionId } : {}),
    scopeKey: input.scopeKey,
    trust: EVENT_TRUST[input.type] ?? "T2",
    occurredAt: input.occurredAt,
    ...(input.externalId ? { externalId: input.externalId } : {}),
    contentHash: sha256(canonicalJson({ type: input.type, payload: scrubbed.value })),
    payload: scrubbed.value,
    redaction,
  };
}
