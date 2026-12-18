import type { AppendEventInput } from "../../memory/local/events.js";
import type { DiagnosticEnvelope } from "../../quality/diagnostic.js";
import type { SnapshotInput } from "../../session/snapshot.js";

export type ClientId = "claude-code" | "opencode" | "codex" | "paperclip";

export interface CapabilitySet {
  hooks: string[];
  mcp: boolean;
  skills: boolean;
  sessionEvents: string[];
  modelAccess: "none" | "sampling" | "external";
  /** Non-fatal capability warnings, aggregated by `schnee doctor`. */
  warnings?: string[];
}

/** The eight interfaces every client adapter implements (ADR-0009). */
export interface ClientAdapter {
  readonly id: ClientId;
  readonly version: string;
  capabilities(): Promise<CapabilitySet>;
  events: EventCollector;
  sessions: SessionAdapter;
  skills: SkillAdapter;
  context: ContextProvider;
  feedback: FeedbackProvider;
  models: ModelProvider;
}

export interface EventCollector {
  /** Client payload -> common event, or null when it carries nothing learnable. */
  normalize(raw: unknown): AppendEventInput | null;
  collect(event: AppendEventInput): Promise<void>;
}

export interface ClientSessionRef {
  client: ClientId;
  externalId: string;
}

export interface ImportSource {
  id: string;
  source: string;
  description?: string;
}

export interface SessionAdapter {
  currentSession(): Promise<ClientSessionRef | null>;
  snapshotHints(): Promise<Partial<SnapshotInput>>;
  /** Only used after explicit user consent. */
  listImportable(): Promise<ImportSource[]>;
}

export interface SkillDescriptor {
  id: string;
  lineageId: string;
  name: string;
  version: number;
  capabilities: string[];
}

export interface ExportTarget {
  directory: string;
  dryRun?: boolean;
}

export interface ExportResult {
  written: string[];
  skipped: string[];
}

export interface SkillAdapter {
  listAvailable(scopeKey: string): Promise<SkillDescriptor[]>;
  exportSkills(skills: SkillDescriptor[], target: ExportTarget): Promise<ExportResult>;
}

export interface ContextQuery {
  text: string;
  scopeKey: string;
  budgetTokens?: number;
}

export interface ContextPayload {
  text: string;
  truncated: boolean;
  knowledgeIds: string[];
}

export interface ContextProvider {
  /** Injects reference data (never system instructions) within a budget. */
  buildContext(query: ContextQuery): Promise<ContextPayload>;
}

export interface FeedbackInput {
  source: string;
  payload: unknown;
}

export interface FeedbackProvider {
  collectFeedback(input: FeedbackInput): Promise<DiagnosticEnvelope[]>;
}

export interface CapabilityRequirement {
  reason: string;
  minVersion?: string;
}

export interface CapabilityDiscovery {
  discover(): Promise<CapabilitySet>;
  requires(reason: string, minVersion?: string): CapabilityRequirement;
}

export interface ModelRequest {
  purpose: "cause-analysis" | "generalization" | "skill-compile" | "summary";
  input: string;
  maxTokens?: number;
}

export interface ModelResponse {
  text: string;
  modelId: string;
  provider: string;
  inputTokens?: number;
  outputTokens?: number;
}

export interface ModelProvider {
  readonly kind: "mcp-sampling" | "external-api" | "none";
  invoke(request: ModelRequest): Promise<ModelResponse>;
}
