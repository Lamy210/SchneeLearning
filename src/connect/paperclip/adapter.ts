import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve, sep } from "node:path";
import { z } from "zod";
import type { AppendEventInput } from "../../memory/local/events.js";
import type { DiagnosticEnvelope } from "../../quality/diagnostic.js";
import type { SnapshotInput } from "../../session/snapshot.js";
import type {
  ClientAdapter,
  ContextPayload,
  ContextQuery,
  FeedbackInput,
  SkillAdapter,
} from "../contract/types.js";

/** Task document resource on the Paperclip control plane (MCP resource). */
export function paperclipTaskUri(taskId: string): string {
  return `paperclip://tasks/${taskId}`;
}

/** Minimal MCP surface the adapter depends on; a real client fills this in. */
export interface PaperclipMcpPort {
  readResource(uri: string): Promise<{ uri: string; text: string; mimeType?: string }>;
  callTool(name: string, args: Record<string, unknown>): Promise<unknown>;
  listTools?(): Promise<readonly string[]>;
}

export const paperclipTaskSchema = z.object({
  id: z.string().optional(),
  title: z.string().min(1),
  description: z.string().optional(),
  status: z.string().optional(),
  openItems: z.array(z.string()).optional(),
  decisions: z.array(z.string()).optional(),
  comments: z
    .array(
      z.object({
        author: z.string().optional(),
        body: z.string(),
        at: z.string().optional(),
      }),
    )
    .optional(),
  approval: z.object({ state: z.string() }).optional(),
});

export type PaperclipTask = z.infer<typeof paperclipTaskSchema>;

const STATUS_MAP: Record<string, SnapshotInput["task"]["status"]> = {
  todo: "in_progress",
  queued: "in_progress",
  in_progress: "in_progress",
  active: "in_progress",
  blocked: "blocked",
  paused: "paused",
  on_hold: "paused",
  done: "done",
  completed: "done",
};

const MAX_COMMENT_CHARS = 500;

/**
 * Maps a control-plane task into the snapshot core (CLNT-PC-041): the title,
 * goal and status fill the task fields, open items and decisions are carried
 * over, and the approval state is a fact decision. Comments stay in the
 * client-specific section because they are context, not decided facts.
 */
export function mapTaskToSnapshotHints(
  task: PaperclipTask,
  client: { id: "paperclip"; version: string },
): Partial<SnapshotInput> {
  const decisions = [
    ...(task.decisions ?? []).map((text) => ({ text, basis: "fact" as const, confidence: 1 })),
    ...(task.approval
      ? [
          {
            text: `Paperclip approval state: ${task.approval.state}`,
            basis: "fact" as const,
            confidence: 1,
          },
        ]
      : []),
  ];
  return {
    client,
    task: {
      title: task.title,
      ...(task.description ? { goal: task.description } : {}),
      status: STATUS_MAP[task.status ?? ""] ?? "in_progress",
    },
    ...(task.openItems && task.openItems.length > 0
      ? { openTasks: task.openItems.map((text) => ({ text })) }
      : {}),
    ...(decisions.length > 0 ? { decisions } : {}),
    clientSpecific: {
      paperclip: {
        ...(task.id ? { taskId: task.id } : {}),
        ...(task.approval ? { approvalState: task.approval.state } : {}),
        commentCount: task.comments?.length ?? 0,
        comments: (task.comments ?? []).map((comment) => ({
          ...(comment.author ? { author: comment.author } : {}),
          ...(comment.at ? { at: comment.at } : {}),
          body:
            comment.body.length > MAX_COMMENT_CHARS
              ? comment.body.slice(0, MAX_COMMENT_CHARS)
              : comment.body,
        })),
      },
    },
  };
}

/** Control-plane writes the adapter may perform (CLNT-PC-043). */
export type ControlPlaneAction =
  | { kind: "complete"; taskId: string; summary: string }
  | { kind: "blocker"; taskId: string; reason: string }
  | { kind: "comment"; taskId: string; body: string };

export const CONTROL_PLANE_TOOLS: Readonly<Record<ControlPlaneAction["kind"], string>> = {
  complete: "paperclip.report_completion",
  blocker: "paperclip.update_blocker",
  comment: "paperclip.add_comment",
};

/** Approval, revocation, skill or policy changes are never Paperclip writes. */
const FORBIDDEN_TOOL = /(approv|revok|skill|policy|grant|permission|escalat|expir)/i;

export function isForbiddenControlTool(tool: string): boolean {
  return FORBIDDEN_TOOL.test(tool);
}

export type ControlPlaneResult =
  | { ok: true; tool: string }
  | { ok: false; code: "not-configured" | "forbidden" | "disconnected"; reason: string };

/**
 * Performs one allowlisted control-plane operation. The tool is derived from
 * the action kind, so callers cannot smuggle approval or revocation writes;
 * a disconnection is reported, never thrown.
 */
export async function updateControlPlane(
  port: PaperclipMcpPort | undefined,
  action: ControlPlaneAction,
): Promise<ControlPlaneResult> {
  if (!port)
    return { ok: false, code: "not-configured", reason: "Paperclip MCP is not configured" };
  const tool = CONTROL_PLANE_TOOLS[action.kind];
  if (isForbiddenControlTool(tool)) {
    return {
      ok: false,
      code: "forbidden",
      reason: `${tool} is not an allowed control-plane write`,
    };
  }
  const args =
    action.kind === "complete"
      ? { taskId: action.taskId, summary: action.summary }
      : action.kind === "blocker"
        ? { taskId: action.taskId, reason: action.reason }
        : { taskId: action.taskId, body: action.body };
  try {
    await port.callTool(tool, args);
    return { ok: true, tool };
  } catch (error) {
    return {
      ok: false,
      code: "disconnected",
      reason: error instanceof Error ? error.message : String(error),
    };
  }
}

export interface FetchArtifactOptions {
  port: PaperclipMcpPort;
  uri: string;
  /** Writes are confined to this directory (CLNT-PC-042). */
  workdir: string;
  relativePath: string;
  maxBytes?: number;
}

/** Fetches an artifact over MCP and writes it inside the working directory. */
export async function fetchArtifactToWorkdir(
  options: FetchArtifactOptions,
): Promise<{ path: string; bytes: number }> {
  const root = resolve(options.workdir);
  const target = resolve(root, options.relativePath);
  if (target !== root && !target.startsWith(`${root}${sep}`)) {
    throw new Error(`refusing to write outside the working directory: ${options.relativePath}`);
  }
  const resource = await options.port.readResource(options.uri);
  const bytes = Buffer.byteLength(resource.text, "utf8");
  const max = options.maxBytes ?? 1024 * 1024;
  if (bytes > max) throw new Error(`artifact exceeds ${max} bytes`);
  mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
  writeFileSync(target, resource.text, { mode: 0o600 });
  return { path: target, bytes };
}

export interface PaperclipAdapterOptions {
  scopeKey: string;
  version?: string;
  repo?: SnapshotInput["repo"];
  /** Control-plane task to mirror into the snapshot. */
  taskId?: string;
  /** Omitted when Paperclip is not configured; the adapter then stays disabled. */
  mcp?: PaperclipMcpPort;
  search?: (query: ContextQuery) => ContextPayload | Promise<ContextPayload>;
  feedback?: (input: FeedbackInput) => DiagnosticEnvelope[] | Promise<DiagnosticEnvelope[]>;
  skills?: Pick<SkillAdapter, "listAvailable" | "exportSkills">;
  /** Receives non-fatal errors such as out-of-scope reads. Never called with secrets. */
  onError?: (message: string) => void;
}

/** The adapter plus the errors it recorded, so callers can surface them. */
export interface PaperclipAdapter extends ClientAdapter {
  errors(): readonly string[];
}

/**
 * Paperclip adapter (CLNT-PC-040..045). The integration is optional: without a
 * configured MCP port it reports `unavailable` and every local feature keeps
 * working. It never reads Paperclip credentials and never changes Schnee
 * approvals or revocations.
 */
export function createPaperclipAdapter(options: PaperclipAdapterOptions): PaperclipAdapter {
  const version = options.version ?? "0.1.0";
  const recorded: string[] = [];
  const record = (message: string): void => {
    recorded.push(message);
    options.onError?.(message);
  };
  const sessionClient = { id: "paperclip" as const, version };

  async function readTask(): Promise<PaperclipTask | undefined> {
    if (!options.mcp || !options.taskId) return undefined;
    const uri = paperclipTaskUri(options.taskId);
    try {
      const resource = await options.mcp.readResource(uri);
      return paperclipTaskSchema.parse(JSON.parse(resource.text));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const denied = /(403|forbidden|unauthori[sz]ed|permission)/i.test(message)
        ? "permission denied: "
        : "";
      record(`${denied}reading ${uri} failed: ${message}`);
      return undefined;
    }
  }

  return {
    id: "paperclip",
    version,
    errors: () => [...recorded],
    capabilities: async () => {
      const base = {
        hooks: [] as string[],
        mcp: false,
        skills: options.skills !== undefined,
        sessionEvents: [] as string[],
        modelAccess: "none" as const,
      };
      if (!options.mcp) {
        return { ...base, warnings: ["Paperclip is not configured: integration disabled"] };
      }
      try {
        if (options.mcp.listTools) await options.mcp.listTools();
        return { ...base, mcp: true };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        record(`Paperclip MCP unavailable: ${message}`);
        return { ...base, warnings: [`Paperclip MCP unavailable: ${message}`] };
      }
    },
    events: {
      normalize(_raw: unknown): AppendEventInput | null {
        // Paperclip has no hook stream; context is pulled over MCP instead.
        return null;
      },
      async collect() {
        // Nothing to collect without a hook stream.
      },
    },
    sessions: {
      async currentSession() {
        return options.mcp && options.taskId
          ? { client: "paperclip" as const, externalId: options.taskId }
          : null;
      },
      async snapshotHints(): Promise<Partial<SnapshotInput>> {
        const base: Partial<SnapshotInput> = {
          client: sessionClient,
          ...(options.repo ? { repo: options.repo } : {}),
        };
        const task = await readTask();
        return task ? { ...base, ...mapTaskToSnapshotHints(task, sessionClient) } : base;
      },
      async listImportable() {
        return options.mcp
          ? [
              {
                id: "paperclip-control-plane",
                source: "mcp",
                description: "Paperclip task documents and artifacts (import requires consent)",
              },
            ]
          : [];
      },
    },
    skills: {
      async listAvailable(scopeKey) {
        return options.skills ? options.skills.listAvailable(scopeKey) : [];
      },
      async exportSkills(skills, target) {
        if (!options.skills) return { written: [], skipped: skills.map((skill) => skill.id) };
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
