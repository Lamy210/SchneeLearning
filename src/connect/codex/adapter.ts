import type { AppendEventInput } from "../../memory/local/events.js";
import type { EnqueueJobInput } from "../../memory/local/jobs.js";
import type { DiagnosticEnvelope } from "../../quality/diagnostic.js";
import type { SnapshotInput } from "../../session/snapshot.js";
import { canonicalJson, sha256 } from "../../shared/hash.js";
import type { RedactionReport } from "../../shared/schemas.js";
import type { SkillVersionRecord } from "../../skill/record.js";
import {
  exportActiveSkills,
  nativeCompatBlocker,
  type SkillDelivery,
  type SkillRegistry,
  selectExportableSkills,
} from "../../skill/registry.js";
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

/** Project skills directory read by Codex (official integration point). */
export const CODEX_SKILLS_DIR = ".agents/skills";
/** Personal skills directory read by Codex. Needs `~` expansion before use as an allowed dir. */
export const CODEX_PERSONAL_SKILLS_DIR = "~/.codex/skills";
/** Project hook configuration (also configurable under `[[hooks.*]]` in config.toml). */
export const CODEX_HOOKS_FILE = ".codex/hooks.json";
/** Hooks shipped in Codex CLI 0.114.0; older versions degrade to notify only. */
export const MIN_HOOKS_VERSION = "0.114.0";

/**
 * Documented Codex hook names (docs/specifications/client-adapters.md §6.2).
 * Codex hooks use the same payload shape as Claude Code hooks
 * (`hook_event_name`, `session_id`, `tool_name`, `tool_input`).
 */
const HOOK_TO_EVENT: Record<string, string> = {
  SessionStart: "session.started",
  UserPromptSubmit: "prompt.submitted",
  PostToolUse: "tool.completed",
  PostToolUseFailure: "tool.failed",
  Stop: "agent.response",
  SessionEnd: "session.ended",
};

const COMPACT_HOOKS = new Set(["PreCompact", "PostCompact"]);

const BASIC_HOOKS = ["SessionStart", "UserPromptSubmit", "PostToolUse", "Stop"];
const EXTENDED_HOOKS = [
  ...BASIC_HOOKS,
  "PostToolUseFailure",
  "SessionEnd",
  "PreCompact",
  "PostCompact",
];

/** Known majors: 0 (current Codex CLI) and 1 (next API generation). */
export function isKnownCodexVersion(version: string): boolean {
  const major = Number.parseInt(version.split(".")[0] ?? "", 10);
  return major === 0 || major === 1;
}

function versionAtLeast(version: string, minimum: string): boolean {
  const parse = (value: string): number[] =>
    value.split(".").map((part) => Number.parseInt(part, 10) || 0);
  const [a = 0, b = 0, c = 0] = parse(version);
  const [x = 0, y = 0, z = 0] = parse(minimum);
  if (a !== x) return a > x;
  if (b !== y) return b > y;
  return c >= z;
}

export interface CodexAdapterOptions {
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
  return {};
}

/**
 * Codex adapter (CLNT-CX-030..036). It only maps documented hook payloads and
 * never reads Codex credentials or internal session files.
 */
export function createCodexAdapter(options: CodexAdapterOptions): ClientAdapter {
  const version = options.version ?? "0.1.0";
  const now = options.now ?? (() => new Date().toISOString());

  return {
    id: "codex",
    version,
    capabilities: async () => {
      const known = isKnownCodexVersion(version);
      const hooksSupported = versionAtLeast(version, MIN_HOOKS_VERSION);
      const hooks = !known || !hooksSupported ? BASIC_HOOKS : EXTENDED_HOOKS;
      const warnings: string[] = [];
      if (!known) warnings.push(`unknown Codex version ${version}: basic collection only`);
      if (!hooksSupported) {
        warnings.push(`Codex hooks require ${MIN_HOOKS_VERSION}; notify-only collection`);
      }
      return {
        hooks,
        mcp: true,
        skills: true,
        sessionEvents: ["session.started", "session.ended"],
        modelAccess: "none",
        ...(warnings.length > 0 ? { warnings } : {}),
      };
    },
    events: {
      normalize(raw: unknown): AppendEventInput | null {
        const object = asObject(raw);
        if (!object) return null;
        const hook = hookName(object);
        if (!hook) return null;
        const type = HOOK_TO_EVENT[hook];
        if (!type) return null;

        const sessionId = stringField(object, "session_id", "sessionId");
        const externalId = stringField(object, "tool_use_id", "uuid", "event_id");
        return buildCommonEvent({
          type,
          client: "codex",
          ...(options.clientInstanceId ? { clientInstanceId: options.clientInstanceId } : {}),
          ...(sessionId ? { sessionId } : {}),
          scopeKey: options.scopeKey,
          occurredAt: now(),
          ...(externalId ? { externalId } : {}),
          payload: payloadFor(type, object),
          ...(options.redaction ? { redaction: options.redaction } : {}),
        });
      },
      async collect() {
        // Hook handlers register events through handleCodexHook.
      },
    },
    sessions: {
      async currentSession() {
        return options.sessionId ? { client: "codex", externalId: options.sessionId } : null;
      },
      async snapshotHints(): Promise<Partial<SnapshotInput>> {
        return {
          client: { id: "codex", version },
          ...(options.repo ? { repo: options.repo } : {}),
        };
      },
      async listImportable() {
        // No documented export means no import source; internal files are never read.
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
 * Short-lived Codex hook handler (CLNT-CX-032, CLNT-UC-003): register the event
 * and its job only; never block the client, never throw.
 */
export function handleCodexHook(
  adapter: ClientAdapter,
  raw: unknown,
  runtime: HookRuntime,
  options: { maxAttempts?: number; maxPayloadBytes?: number } = {},
): HookOutcome {
  try {
    const object = asObject(raw);
    const hook = object ? hookName(object) : undefined;
    if (object && hook && COMPACT_HOOKS.has(hook)) {
      const sessionId = stringField(object, "session_id", "sessionId");
      const job: EnqueueJobInput = {
        type: "session.checkpoint",
        idempotencyKey: `checkpoint:${sessionId ?? "unknown"}:${hook}:${sha256(canonicalJson(object))}`,
        payload: {
          phase: hook === "PreCompact" ? "pre" : "post",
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
      warning: `unknown or unsupported hook: ${hook ?? "missing hook name"}`,
    });
  } catch (error) {
    return { handled: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export interface CodexSkillAdapterOptions {
  registry: SkillRegistry;
  scopeKey: string;
  isAuthorized: (record: SkillVersionRecord) => boolean;
  /** Client-configured skills directories; exports outside them are refused (SKILL-041). */
  allowedDirs: readonly string[];
  /**
   * How skills reach the client. Codex reads native SKILL.md files, so the
   * default is "native-compat" (no revalidation); "managed" requires an MCP
   * load path that revalidates (SKL-012).
   */
  delivery?: SkillDelivery;
  now?: string;
}

/**
 * Bridges the skill registry to Codex's documented skills load path
 * (CLNT-CX-033): only Active, approved, unexpired and authorized skills are
 * listed or exported, every export carries the manifest, and foreign files in
 * the load path are never overwritten.
 */
export function createCodexSkillAdapter(
  options: CodexSkillAdapterOptions,
): Pick<SkillAdapter, "listAvailable" | "exportSkills"> {
  const now = () => options.now ?? new Date().toISOString();
  return {
    async listAvailable(scopeKey) {
      const delivery = options.delivery ?? "native-compat";
      const { exportable } = selectExportableSkills({
        entries: options.registry.list(scopeKey),
        scopeKey,
        isAuthorized: options.isAuthorized,
        now: now(),
      });
      return exportable
        .filter(({ record }) => delivery === "managed" || !nativeCompatBlocker(record))
        .map(({ record }) => ({
          id: record.id,
          lineageId: record.lineageId,
          name: record.name,
          version: record.version,
          capabilities: record.capabilities,
        }));
    },
    async exportSkills(skills, target) {
      const outcome = exportActiveSkills({
        registry: options.registry,
        scopeKey: options.scopeKey,
        targetDir: target.directory,
        isAuthorized: options.isAuthorized,
        allowedDirs: options.allowedDirs,
        delivery: options.delivery ?? "native-compat",
        onlyIds: skills.map((skill) => skill.id),
        ...(target.dryRun !== undefined ? { dryRun: target.dryRun } : {}),
        now: now(),
      });
      return { written: outcome.written, skipped: outcome.skipped.map((entry) => entry.id) };
    },
  };
}
