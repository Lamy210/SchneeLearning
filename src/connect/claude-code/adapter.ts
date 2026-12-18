import type { AppendEventInput } from "../../memory/local/events.js";
import type { EnqueueJobInput } from "../../memory/local/jobs.js";
import type { DiagnosticEnvelope } from "../../quality/diagnostic.js";
import type { SnapshotInput } from "../../session/snapshot.js";
import { canonicalEventKey } from "../../shared/event-key.js";
import { canonicalJson, sha256 } from "../../shared/hash.js";
import type { RedactionReport } from "../../shared/schemas.js";
import type {
  ClientAdapter,
  ContextPayload,
  ContextQuery,
  FeedbackInput,
  SkillAdapter,
} from "../contract/types.js";
import { scrubPayload } from "../shared/scrub.js";

/** Documented Claude Code hook names (docs/specifications/client-adapters.md §4.2). */
const HOOK_TO_EVENT: Record<string, string> = {
  SessionStart: "session.started",
  UserPromptSubmit: "prompt.submitted",
  PostToolUse: "tool.completed",
  PostToolUseFailure: "tool.failed",
  Stop: "agent.response",
  SubagentStop: "subagent.result",
  SessionEnd: "session.ended",
};

const EVENT_TRUST: Record<string, AppendEventInput["trust"]> = {
  "prompt.submitted": "T1",
  "tool.completed": "T1",
  "tool.failed": "T1",
  "agent.response": "T2",
  "subagent.result": "T2",
  "session.started": "T2",
  "session.ended": "T2",
};

const COMPACT_HOOKS = new Set(["PreCompact", "PostCompact"]);

const BASE_REDACTION: RedactionReport = {
  applied: false,
  detectors: [],
  fields: [],
  classification: "D1",
};

export interface ClaudeCodeAdapterOptions {
  scopeKey: string;
  version?: string;
  clientInstanceId?: string;
  now?: () => string;
  redaction?: RedactionReport;
  repo?: SnapshotInput["repo"];
  sessionId?: string;
  search?: (query: ContextQuery) => ContextPayload | Promise<ContextPayload>;
  feedback?: (input: FeedbackInput) => DiagnosticEnvelope[] | Promise<DiagnosticEnvelope[]>;
  skills?: Pick<SkillAdapter, "listAvailable" | "exportSkills">;
}

function asObject(raw: unknown): Record<string, unknown> | undefined {
  return raw !== null && typeof raw === "object" && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : undefined;
}

function stringField(raw: Record<string, unknown>, ...keys: string[]): string | undefined {
  for (const key of keys) {
    const value = raw[key];
    if (typeof value === "string" && value.length > 0) return value;
  }
  return undefined;
}

function hookName(raw: Record<string, unknown>): string | undefined {
  return stringField(raw, "hook_event_name", "hook");
}

function filesFromToolInput(toolInput: Record<string, unknown> | undefined): string[] {
  if (!toolInput) return [];
  return [toolInput.file_path, toolInput.notebook_path].filter(
    (value): value is string => typeof value === "string" && value.length > 0,
  );
}

function sessionIdOf(raw: Record<string, unknown>): string | undefined {
  return stringField(raw, "session_id", "sessionId");
}

function externalIdOf(raw: Record<string, unknown>): string | undefined {
  return stringField(raw, "tool_use_id", "uuid", "event_id");
}

function payloadFor(type: string, raw: Record<string, unknown>): Record<string, unknown> {
  if (type === "prompt.submitted") {
    return { text: stringField(raw, "prompt") ?? "" };
  }
  if (type === "tool.completed" || type === "tool.failed") {
    const toolInput = asObject(raw.tool_input);
    const files = filesFromToolInput(toolInput);
    const command = typeof toolInput?.command === "string" ? toolInput.command : undefined;
    const error = stringField(raw, "error")?.slice(0, 500);
    return {
      tool: (stringField(raw, "tool_name") ?? "unknown").toLowerCase(),
      ...(files.length > 0 ? { files } : {}),
      ...(command ? { command } : {}),
      ...(type === "tool.failed" ? { error: error ?? "unknown" } : {}),
    };
  }
  if (type === "session.started") {
    return { source: stringField(raw, "source") ?? "unknown" };
  }
  if (type === "session.ended") {
    return { reason: stringField(raw, "reason") ?? "unknown" };
  }
  if (type === "subagent.result") {
    return { agentType: stringField(raw, "agent_type") ?? "unknown" };
  }
  return {};
}

/**
 * Claude Code adapter (CLNT-CC-010, CLNT-CC-015). It only maps documented
 * hook payloads; unknown hooks are ignored with a warning upstream.
 */
export function createClaudeCodeAdapter(options: ClaudeCodeAdapterOptions): ClientAdapter {
  const version = options.version ?? "0.1.0";
  const now = options.now ?? (() => new Date().toISOString());

  return {
    id: "claude-code",
    version,
    capabilities: async () => ({
      hooks: [...Object.keys(HOOK_TO_EVENT), ...COMPACT_HOOKS],
      mcp: true,
      skills: true,
      sessionEvents: ["session.started", "session.ended", "session.idle"],
      modelAccess: "none",
    }),
    events: {
      normalize(raw: unknown): AppendEventInput | null {
        const object = asObject(raw);
        if (!object) return null;
        const hook = hookName(object);
        if (!hook) return null;
        const type = HOOK_TO_EVENT[hook];
        if (!type) return null;

        const payload = payloadFor(type, object);
        const scrubbed = scrubPayload(payload);
        const redaction: RedactionReport = scrubbed.applied
          ? {
              ...(options.redaction ?? BASE_REDACTION),
              applied: true,
              detectors: [
                ...new Set([...(options.redaction?.detectors ?? []), "adapter-secret-scrub"]),
              ],
            }
          : (options.redaction ?? BASE_REDACTION);
        const sessionId = sessionIdOf(object);
        const externalId = externalIdOf(object);
        return {
          type,
          source: {
            client: "claude-code",
            ...(options.clientInstanceId ? { clientInstanceId: options.clientInstanceId } : {}),
          },
          ...(sessionId ? { sessionId } : {}),
          scopeKey: options.scopeKey,
          trust: EVENT_TRUST[type] ?? "T2",
          occurredAt: now(),
          ...(externalId ? { externalId } : {}),
          contentHash: sha256(canonicalJson({ type, payload: scrubbed.value })),
          payload: scrubbed.value,
          redaction,
        };
      },
      async collect() {
        // Hook handlers register events through handleClaudeCodeHook.
      },
    },
    sessions: {
      async currentSession() {
        return options.sessionId ? { client: "claude-code", externalId: options.sessionId } : null;
      },
      async snapshotHints(): Promise<Partial<SnapshotInput>> {
        return {
          client: { id: "claude-code", version },
          ...(options.repo ? { repo: options.repo } : {}),
        };
      },
      async listImportable() {
        // Import uses official means only, after explicit consent.
        return [];
      },
    },
    skills: {
      async listAvailable() {
        return options.skills ? options.skills.listAvailable("" as never) : [];
      },
      async exportSkills(skills, target) {
        if (!options.skills) {
          return { written: [], skipped: skills.map((skill) => skill.id) };
        }
        return options.skills.exportSkills(skills, target);
      },
    },
    context: {
      async buildContext(query) {
        const payload = options.search
          ? await options.search(query)
          : { text: "", truncated: false, knowledgeIds: [] };
        const maxChars = (query.budgetTokens ?? 1000) * 4;
        const text =
          payload.text.length > maxChars ? payload.text.slice(0, maxChars) : payload.text;
        return {
          text,
          truncated: payload.truncated || text.length < payload.text.length,
          knowledgeIds: payload.knowledgeIds,
        };
      },
    },
    feedback: {
      async collectFeedback(input) {
        return options.feedback ? options.feedback(input) : [];
      },
    },
    models: {
      kind: "none",
      async invoke() {
        throw new Error("no model access is configured");
      },
    },
  };
}

export interface HookRuntime {
  appendEventWithJob(
    event: AppendEventInput,
    job: EnqueueJobInput,
  ): {
    event: { status: string; event: { eventKey: string } };
    job: { id: string; created: boolean };
  };
  enqueueJob(job: EnqueueJobInput): { id: string; created: boolean };
  warn?(message: string): void;
}

export interface HookOutcome {
  handled: boolean;
  eventType?: string;
  jobType?: string;
  warning?: string;
  error?: string;
}

function withBusyRetry<T>(
  fn: () => T,
  maxAttempts: number,
): { ok: true; value: T } | { ok: false; error: string } {
  let last = "";
  for (let attempt = 0; attempt < Math.max(1, maxAttempts); attempt += 1) {
    try {
      return { ok: true, value: fn() };
    } catch (error) {
      last = error instanceof Error ? error.message : String(error);
      // SQLite waits via busy_timeout; retry only transient locks.
      if (!/SQLITE_BUSY|database is locked/i.test(last)) return { ok: false, error: last };
    }
  }
  return { ok: false, error: last };
}

/**
 * Short-lived hook handler (CLNT-CC-011, CLNT-UC-003): it only appends the
 * event and registers a job. It never calls a model or the network and never
 * throws into the client.
 */
export function handleClaudeCodeHook(
  adapter: ClientAdapter,
  raw: unknown,
  runtime: HookRuntime,
  options: { maxAttempts?: number } = {},
): HookOutcome {
  try {
    const object = asObject(raw);
    const hook = object ? hookName(object) : undefined;
    if (object && hook && COMPACT_HOOKS.has(hook)) {
      const job: EnqueueJobInput = {
        type: "session.checkpoint",
        idempotencyKey: `checkpoint:${sessionIdOf(object) ?? "unknown"}:${hook}:${sha256(canonicalJson(object))}`,
        payload: {
          phase: hook === "PreCompact" ? "pre" : "post",
          sessionId: sessionIdOf(object) ?? null,
        },
      };
      const result = withBusyRetry(() => runtime.enqueueJob(job), options.maxAttempts ?? 3);
      return {
        handled: true,
        jobType: job.type,
        ...(result.ok ? {} : { error: result.error }),
      };
    }

    const event = adapter.events.normalize(raw);
    if (!event) {
      const warning = `unknown or unsupported hook: ${hook ?? "missing hook name"}`;
      runtime.warn?.(warning);
      return { handled: false, warning };
    }
    const eventKey = canonicalEventKey({
      client: event.source.client,
      ...(event.source.clientInstanceId ? { clientInstanceId: event.source.clientInstanceId } : {}),
      ...(event.sessionId ? { sessionId: event.sessionId } : {}),
      type: event.type,
      ...(event.externalId ? { externalId: event.externalId } : {}),
      occurredAt: event.occurredAt,
      contentHash: event.contentHash,
    });
    const job: EnqueueJobInput = {
      type: "learning.ingest",
      idempotencyKey: `ingest:${eventKey}`,
      payload: { eventType: event.type },
    };
    const result = withBusyRetry(
      () => runtime.appendEventWithJob(event, job),
      options.maxAttempts ?? 3,
    );
    return {
      handled: true,
      eventType: event.type,
      jobType: job.type,
      ...(result.ok ? {} : { error: result.error }),
    };
  } catch (error) {
    return { handled: false, error: error instanceof Error ? error.message : String(error) };
  }
}
