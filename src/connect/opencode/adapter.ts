import type { DiagnosticEnvelope } from "../../quality/diagnostic.js";
import type { SnapshotInput } from "../../session/snapshot.js";
import { canonicalJson, sha256 } from "../../shared/hash.js";
import type { RedactionReport } from "../../shared/schemas.js";
import type {
  ClientAdapter,
  ContextPayload,
  ContextQuery,
  FeedbackInput,
  SkillAdapter,
} from "../contract/types.js";

import { buildCommonEvent } from "../shared/common-event.js";
import {
  type HookOutcome,
  type HookRuntime,
  registerEventHook,
  withBusyRetry,
} from "../shared/hook.js";

/** Documented OpenCode hook/event mapping (docs/specifications/client-adapters.md §5.2). */
const EVENT_TO_TYPE: Record<string, string> = {
  "session.created": "session.started",
  "chat.message": "prompt.submitted",
  "tool.execute.after": "tool.completed",
  "file.edited": "file.changed",
  "session.idle": "agent.response",
  "session.deleted": "session.ended",
};

const CHECKPOINT_HOOKS = new Set(["experimental.session.compacting", "session.compacted"]);

const BASIC_HOOKS = ["session.created", "session.idle", "tool.execute.after", "chat.message"];
const EXTENDED_HOOKS = [
  ...BASIC_HOOKS,
  "experimental.session.compacting",
  "session.compacted",
  "file.edited",
  "permission.ask",
];

/** Known majors are 1 (V1 plugin API) and 2 (V2). */
export function isKnownOpencodeMajor(version: string): boolean {
  const major = Number.parseInt(version.split(".")[0] ?? "", 10);
  return major === 1 || major === 2;
}

export interface OpencodeAdapterOptions {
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

function field(
  raw: Record<string, unknown>,
  properties: Record<string, unknown> | undefined,
  ...keys: string[]
): string | undefined {
  return stringField(raw, ...keys) ?? (properties ? stringField(properties, ...keys) : undefined);
}

function sessionIdOf(
  raw: Record<string, unknown>,
  properties: Record<string, unknown> | undefined,
): string | undefined {
  const session = asObject(raw.session);
  return (
    field(raw, properties, "sessionID", "session_id", "sessionId") ??
    (session ? stringField(session, "id") : undefined)
  );
}

function externalIdOf(
  raw: Record<string, unknown>,
  properties: Record<string, unknown> | undefined,
): string | undefined {
  return field(raw, properties, "callID", "messageID", "id");
}

function promptText(
  raw: Record<string, unknown>,
  properties: Record<string, unknown> | undefined,
): string {
  const direct = field(raw, properties, "text", "prompt");
  if (direct) return direct;
  const parts = Array.isArray(raw.parts)
    ? raw.parts
    : properties && Array.isArray(properties.parts)
      ? properties.parts
      : [];
  return parts
    .map((part) => asObject(part)?.text)
    .filter((value): value is string => typeof value === "string")
    .join("\n");
}

function payloadFor(
  type: string,
  raw: Record<string, unknown>,
  properties: Record<string, unknown> | undefined,
): Record<string, unknown> {
  if (type === "prompt.submitted") return { text: promptText(raw, properties) };
  if (type === "tool.completed" || type === "tool.failed") {
    const args = asObject(raw.args) ?? (properties ? asObject(properties.args) : undefined);
    const files = [args?.filePath, args?.file_path, args?.path].filter(
      (value): value is string => typeof value === "string" && value.length > 0,
    );
    const command = typeof args?.command === "string" ? args.command : undefined;
    const error = field(raw, properties, "error")?.slice(0, 500);
    return {
      tool: (field(raw, properties, "tool") ?? "unknown").toLowerCase(),
      ...(files.length > 0 ? { files } : {}),
      ...(command ? { command } : {}),
      ...(type === "tool.failed" ? { error: error ?? "unknown" } : {}),
    };
  }
  if (type === "file.changed") {
    const file = field(raw, properties, "file", "path");
    return file ? { files: [file] } : {};
  }
  if (type === "session.started") return { source: "opencode" };
  if (type === "session.ended") return { reason: field(raw, properties, "reason") ?? "idle" };
  return {};
}

/**
 * OpenCode adapter (CLNT-OC-*). It maps documented plugin hooks and events,
 * detects the V1/V2 API by version and degrades to basic collection for
 * unknown versions.
 */
export function createOpencodeAdapter(options: OpencodeAdapterOptions): ClientAdapter {
  const version = options.version ?? "0.1.0";
  const now = options.now ?? (() => new Date().toISOString());

  return {
    id: "opencode",
    version,
    capabilities: async () => {
      const known = isKnownOpencodeMajor(version);
      return {
        hooks: known ? EXTENDED_HOOKS : BASIC_HOOKS,
        mcp: true,
        skills: true,
        sessionEvents: ["session.created", "session.idle", "session.deleted"],
        modelAccess: "none",
        ...(known
          ? {}
          : { warnings: [`unknown OpenCode version ${version}: basic collection only`] }),
      };
    },
    events: {
      normalize(raw: unknown) {
        const object = asObject(raw);
        if (!object) return null;
        const properties = asObject(object.properties);
        const hook = field(object, properties, "event", "type", "hook");
        if (!hook) return null;
        const baseType = EVENT_TO_TYPE[hook];
        if (!baseType) return null;
        const error = field(object, properties, "error");
        const type = hook === "tool.execute.after" && error ? "tool.failed" : baseType;
        const sessionId = sessionIdOf(object, properties);
        const externalId = externalIdOf(object, properties);

        return buildCommonEvent({
          type,
          client: "opencode",
          ...(options.clientInstanceId ? { clientInstanceId: options.clientInstanceId } : {}),
          ...(sessionId ? { sessionId } : {}),
          scopeKey: options.scopeKey,
          occurredAt: now(),
          ...(externalId ? { externalId } : {}),
          payload: payloadFor(type, object, properties),
          ...(options.redaction ? { redaction: options.redaction } : {}),
        });
      },
      async collect() {
        // Plugin handlers register events through handleOpencodeHook.
      },
    },
    sessions: {
      async currentSession() {
        return options.sessionId ? { client: "opencode", externalId: options.sessionId } : null;
      },
      async snapshotHints(): Promise<Partial<SnapshotInput>> {
        return {
          client: { id: "opencode", version },
          ...(options.repo ? { repo: options.repo } : {}),
        };
      },
      async listImportable() {
        // Import uses official means only (opencode export), after consent.
        return [];
      },
    },
    skills: {
      async listAvailable(scopeKey) {
        return options.skills ? options.skills.listAvailable(scopeKey) : [];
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

/**
 * Short-lived OpenCode plugin handler: register the event and its job only,
 * never block the client, never throw (CLNT-UC-003).
 */
export function handleOpencodeHook(
  adapter: ClientAdapter,
  raw: unknown,
  runtime: HookRuntime,
  options: { maxAttempts?: number; maxPayloadBytes?: number } = {},
): HookOutcome {
  try {
    const object = asObject(raw);
    const properties = object ? asObject(object.properties) : undefined;
    const hook = object ? field(object, properties, "event", "type", "hook") : undefined;

    if (object && hook && CHECKPOINT_HOOKS.has(hook)) {
      const sessionId = sessionIdOf(object, properties);
      const job = {
        type: "session.checkpoint",
        idempotencyKey: `checkpoint:${sessionId ?? "unknown"}:${hook}:${sha256(canonicalJson(object))}`,
        payload: {
          phase: hook === "experimental.session.compacting" ? "pre" : "post",
          sessionId: sessionId ?? null,
        },
      };
      const result = withBusyRetry(() => runtime.enqueueJob(job), options.maxAttempts ?? 3);
      return {
        handled: true,
        jobType: job.type,
        ...(result.ok ? {} : { error: result.error }),
      };
    }

    return registerEventHook(adapter, raw, runtime, {
      ...(options.maxAttempts !== undefined ? { maxAttempts: options.maxAttempts } : {}),
      ...(options.maxPayloadBytes !== undefined
        ? { maxPayloadBytes: options.maxPayloadBytes }
        : {}),
      warning: `unknown or unsupported event: ${hook ?? "missing event name"}`,
    });
  } catch (error) {
    return { handled: false, error: error instanceof Error ? error.message : String(error) };
  }
}
