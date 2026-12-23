import { z } from "zod";
import { sha256 } from "../shared/hash.js";
import { type KnowledgeRecord, knowledgeRecordSchema } from "../shared/schemas.js";
import { scrubSecrets } from "../shared/scrub.js";
import {
  computeArtifactDigest,
  computeContentHash,
  computeManifestDigest,
  type SkillHistoryEntry,
  type SkillStatus,
  type SkillVersionRecord,
} from "./record.js";

/** The subset of a knowledge record the compiler consumes. */
export interface CompileKnowledgeInput {
  id: string;
  kind: string;
  status: string;
  title: string;
  statement: string;
  /** Original text, kept verbatim (SKL-022). */
  original: string;
  language?: string;
  appliesWhen?: string[];
  notAppliesWhen?: string[];
  sourceEvents?: string[];
  commit?: string;
}

export function compileInputFromKnowledge(
  record: KnowledgeRecord,
  commit?: string,
): CompileKnowledgeInput {
  const parsed = knowledgeRecordSchema.parse(record);
  return {
    id: parsed.id,
    kind: parsed.kind,
    status: parsed.status,
    title: parsed.title,
    statement: parsed.statement,
    original: parsed.text.original,
    ...(parsed.text.language ? { language: parsed.text.language } : {}),
    appliesWhen: parsed.applicability?.appliesWhen ?? [],
    notAppliesWhen: parsed.applicability?.notAppliesWhen ?? [],
    sourceEvents: parsed.sourceEvents,
    ...(commit ? { commit } : {}),
  };
}

export interface DerivedTranslation {
  language: string;
  text: string;
  source: "llm" | "human";
  confidence: number;
}

export interface SkillProvenance {
  knowledgeIds: string[];
  events: string[];
  commits: string[];
}

export interface SkillEvaluationCase {
  taskId: string;
  applies: boolean;
  succeeded: boolean;
  baselineSucceeded?: boolean;
}

export interface SkillEvaluation {
  cases: number;
  applicableCases: number;
  applicableSuccessRate: number;
  misapplications: number;
  regressions: number;
  acceptable: boolean;
  reasons: string[];
}

/**
 * Evaluates a candidate on applicable tasks (SKL-023). A misapplication or a
 * regression blocks approval; the result is kept as the approval basis.
 */
export function evaluateSkillCases(
  cases: readonly SkillEvaluationCase[],
  options: { minSuccessRate?: number } = {},
): SkillEvaluation {
  const min = options.minSuccessRate ?? 0.5;
  const applicable = cases.filter((item) => item.applies);
  const successes = applicable.filter((item) => item.succeeded).length;
  const successesOnBaseline = cases.filter(
    (item) => item.baselineSucceeded === true && item.succeeded,
  ).length;
  const baselineCases = cases.filter((item) => item.baselineSucceeded !== undefined);
  const rate = applicable.length === 0 ? 0 : successes / applicable.length;
  const misapplications = applicable.filter((item) => !item.succeeded).length;
  const regressions = cases.filter(
    (item) => item.baselineSucceeded === true && !item.succeeded,
  ).length;
  const reasons: string[] = [];
  if (applicable.length === 0) reasons.push("no applicable cases were evaluated");
  if (misapplications > 0) reasons.push(`${misapplications} misapplication(s) on applicable tasks`);
  if (regressions > 0) reasons.push(`${regressions} regression(s) against the baseline`);
  if (applicable.length > 0 && rate < min) {
    reasons.push(`success rate ${rate.toFixed(3)} is below ${min.toFixed(3)}`);
  }
  const acceptable =
    applicable.length > 0 && misapplications === 0 && regressions === 0 && rate >= min;
  if (acceptable) {
    reasons.push(
      `applicable success ${successes}/${applicable.length}` +
        (baselineCases.length > 0
          ? ` (baseline ${successesOnBaseline}/${baselineCases.length})`
          : ""),
    );
  }
  return {
    cases: cases.length,
    applicableCases: applicable.length,
    applicableSuccessRate: rate,
    misapplications,
    regressions,
    acceptable,
    reasons,
  };
}

export interface SkillLlmPort {
  complete(prompt: string): Promise<string>;
}

export const llmCompileOutputSchema = z.object({
  summary: z.string().min(1),
  steps: z.array(z.string().min(1)).min(1),
});

const PRIVATE_KEY = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/;

function llmOutputIsSafe(text: string): boolean {
  return !PRIVATE_KEY.test(text) && scrubSecrets(text) === text;
}

function safeJsonParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

export interface CompiledSkill {
  name: string;
  lineageId: string;
  scopeKey: string;
  status: "pending_approval";
  body: string;
  contentHash: string;
  manifestDigest: string;
  classification: "D0" | "D1" | "D2";
  risk: "R0" | "R1" | "R2";
  appliesWhen: string[];
  notAppliesWhen: string[];
  provenance: SkillProvenance;
  translations: DerivedTranslation[];
  llm?: { used: boolean; discarded?: string };
  evaluation?: SkillEvaluation;
}

export interface CompileSkillOptions {
  name: string;
  lineageId: string;
  scopeKey: string;
  risk?: "R0" | "R1" | "R2";
  classification?: "D0" | "D1" | "D2";
  llm?: SkillLlmPort;
}

function uniqueSorted(values: readonly string[]): string[] {
  return [...new Set(values.filter((value) => value.trim().length > 0))].sort();
}

function renderTemplate(
  name: string,
  knowledge: readonly CompileKnowledgeInput[],
  llm?: { summary: string; steps: string[] },
): string {
  const appliesWhen = uniqueSorted(knowledge.flatMap((item) => item.appliesWhen ?? []));
  const notAppliesWhen = uniqueSorted(knowledge.flatMap((item) => item.notAppliesWhen ?? []));
  const lines = [
    `# ${name}`,
    "",
    "## トリガー",
    "",
    ...(appliesWhen.length > 0
      ? appliesWhen.map((item) => `- ${item}`)
      : ["- 明示された適用条件なし"]),
    "",
    "## 手順",
    "",
    ...knowledge.map((item) => `- ${item.title}: ${item.statement}`),
    "",
    "## 前提",
    "",
    ...knowledge.map((item) => `- ${item.id} (${item.kind}) が Active であること`),
    "",
    "## 使わないとき",
    "",
    ...(notAppliesWhen.length > 0
      ? notAppliesWhen.map((item) => `- ${item}`)
      : ["- 適用条件を満たさないとき"]),
    "",
    "## 検証",
    "",
    ...knowledge.map((item) => `- ${item.title} の再発がないことを確認する`),
  ];
  if (llm) {
    lines.push("", "## 補足（任意の LLM 拡張、検証済み）", "", llm.summary);
    for (const step of llm.steps) lines.push(`- ${step}`);
  }
  lines.push("");
  return lines.join("\n");
}

/**
 * Compiles a Skill from Active knowledge only (SKL-020). The deterministic
 * template is always the base; an optional LLM may only add validated,
 * secret-free supplements (SKL-021). Provenance keeps the source ids, events
 * and commits.
 */
export async function compileSkill(
  knowledge: readonly CompileKnowledgeInput[],
  options: CompileSkillOptions,
): Promise<CompiledSkill> {
  const byId = new Map<string, CompileKnowledgeInput>();
  for (const item of knowledge) byId.set(item.id, item);
  const inputs = [...byId.values()].sort((a, b) => (a.id < b.id ? -1 : 1));
  if (inputs.length === 0) throw new Error("at least one knowledge record is required");
  const notActive = inputs.filter((item) => item.status !== "active");
  if (notActive.length > 0) {
    throw new Error(
      `only Active knowledge may be compiled: ${notActive.map((item) => `${item.id} (${item.status})`).join(", ")}`,
    );
  }

  let llmResult: { summary: string; steps: string[] } | undefined;
  let llmStatus: CompiledSkill["llm"];
  if (options.llm) {
    const prompt = [
      "Compile the following approved knowledge into a short skill supplement.",
      'Return JSON: {"summary": string, "steps": string[]}.',
      ...inputs.map((item) => `- ${item.title}: ${item.statement}`),
    ].join("\n");
    try {
      const raw = await options.llm.complete(prompt);
      if (!llmOutputIsSafe(raw)) {
        llmStatus = { used: false, discarded: "LLM output contained credential material" };
      } else {
        const parsed = llmCompileOutputSchema.safeParse(safeJsonParse(raw));
        if (parsed.success) {
          llmResult = parsed.data;
          llmStatus = { used: true };
        } else {
          llmStatus = { used: false, discarded: "LLM output did not match the schema" };
        }
      }
    } catch (error) {
      llmStatus = {
        used: false,
        discarded: error instanceof Error ? error.message : String(error),
      };
    }
  }

  const appliesWhen = uniqueSorted(inputs.flatMap((item) => item.appliesWhen ?? []));
  const notAppliesWhen = uniqueSorted(inputs.flatMap((item) => item.notAppliesWhen ?? []));
  const body = renderTemplate(options.name, inputs, llmResult);
  const files = [{ path: "SKILL.md", sha256: sha256(body), mode: 0o600 }];
  const contentHash = computeContentHash(files);
  const risk = options.risk ?? "R1";
  const classification = options.classification ?? "D1";
  const manifestDigest = computeManifestDigest(
    computeArtifactDigest(files, options.lineageId),
    {
      scopeKey: options.scopeKey,
      classification,
      risk,
      capabilities: [],
      appliesWhen,
      notAppliesWhen,
      requires: [],
      conflictsWith: [],
      revocationRefs: [],
    },
    options.lineageId,
  );

  return {
    name: options.name,
    lineageId: options.lineageId,
    scopeKey: options.scopeKey,
    status: "pending_approval",
    body,
    contentHash,
    manifestDigest,
    classification,
    risk,
    appliesWhen,
    notAppliesWhen,
    provenance: {
      knowledgeIds: inputs.map((item) => item.id),
      events: uniqueSorted(inputs.flatMap((item) => item.sourceEvents ?? [])),
      commits: uniqueSorted(inputs.flatMap((item) => (item.commit ? [item.commit] : []))),
    },
    translations: [],
    ...(llmStatus ? { llm: llmStatus } : {}),
  };
}

/**
 * Adds a derived translation without touching the original body (SKL-022).
 * A translation is data with its source and confidence; it never changes the
 * applicability, scope or permissions.
 */
export function attachTranslation(
  compiled: CompiledSkill,
  translation: DerivedTranslation,
): CompiledSkill {
  if (translation.text.trim().length === 0) throw new Error("translation text is required");
  if (!llmOutputIsSafe(translation.text)) {
    throw new Error("translation contains credential material");
  }
  if (translation.confidence < 0 || translation.confidence > 1) {
    throw new Error("translation confidence must be within [0, 1]");
  }
  const others = compiled.translations.filter((item) => item.language !== translation.language);
  return {
    ...compiled,
    translations: [...others, { ...translation }].sort((a, b) =>
      a.language < b.language ? -1 : 1,
    ),
  };
}

export function withEvaluation(
  compiled: CompiledSkill,
  evaluation: SkillEvaluation,
): CompiledSkill {
  return { ...compiled, evaluation };
}

export type EvolutionKind = "update" | "merge" | "rollback";

export interface EvolveSkillOptions {
  current: SkillVersionRecord;
  compiled: CompiledSkill;
  now: string;
  kind: EvolutionKind;
  newId: string;
  /** Records merged into the new version (merge). */
  merged?: readonly SkillVersionRecord[];
  /** Previously approved content restored by a rollback. */
  rollbackSource?: SkillVersionRecord;
}

export interface EvolutionResult {
  /** Always pending approval; never Active by itself (SKL-024). */
  next: SkillVersionRecord;
  /** Applied only when `next` is approved, so the old version stays live meanwhile. */
  supersedeOnApproval: SkillVersionRecord[];
}

const ROLLBACK_ALLOWED: ReadonlySet<SkillStatus> = new Set(["active", "superseded", "deprecated"]);

/**
 * Creates the next Skill version for an update, merge or rollback. The old
 * records are superseded only on approval, and a rollback never reactivates a
 * revoked or superseded record directly (SKL-025).
 */
export function evolveSkill(options: EvolveSkillOptions): EvolutionResult {
  const { current, compiled, now, kind } = options;
  if (kind === "rollback") {
    if (!options.rollbackSource) throw new Error("a rollback needs the approved source version");
    if (!ROLLBACK_ALLOWED.has(options.rollbackSource.status)) {
      throw new Error(`cannot roll back to a ${options.rollbackSource.status} record`);
    }
  }
  if (kind === "merge" && (options.merged ?? []).length === 0) {
    throw new Error("a merge needs at least one other record");
  }
  for (const item of options.merged ?? []) {
    if (item.lineageId !== current.lineageId)
      throw new Error("merged records must share the lineage");
  }

  const sources = [current, ...(options.merged ?? [])];
  const version = Math.max(...sources.map((item) => item.version)) + 1;
  const approvalEpoch = Math.max(...sources.map((item) => item.approvalEpoch)) + 1;
  const historyEntry: SkillHistoryEntry = {
    at: now,
    to: "pending_approval",
    version,
    contentHash: compiled.contentHash,
    actor: { type: "agent", id: "skill-evolution" },
    reason:
      kind === "rollback"
        ? `rollback to ${options.rollbackSource?.id} as a new version`
        : `${kind} from ${sources.map((item) => item.id).join(", ")}`,
  };

  const next: SkillVersionRecord = {
    id: options.newId,
    lineageId: current.lineageId,
    name: compiled.name,
    version,
    status: "pending_approval",
    statusVersion: 1,
    approvalEpoch,
    contentHash: compiled.contentHash,
    manifestDigest: compiled.manifestDigest,
    classification: compiled.classification,
    risk: compiled.risk,
    capabilities: [...new Set(sources.flatMap((item) => item.capabilities))].sort(),
    scopeKey: current.scopeKey,
    appliesWhen: compiled.appliesWhen,
    notAppliesWhen: compiled.notAppliesWhen,
    requires: [...new Set(sources.flatMap((item) => item.requires))].sort(),
    conflictsWith: [...new Set(sources.flatMap((item) => item.conflictsWith))].sort(),
    generatedByPrincipalId: "skill-evolution",
    history: [historyEntry],
  };

  const supersedeOnApproval = sources
    .filter((item) => item.status === "active")
    .map((item) => ({
      ...item,
      status: "superseded" as SkillStatus,
      statusVersion: item.statusVersion + 1,
    }));

  return { next, supersedeOnApproval };
}

export interface SuccessRateComparison {
  before: number;
  after: number;
  delta: number;
  improved: boolean;
}

/** Records the success rate before and after an evolution (SKL-024). */
export function compareSuccessRates(before: number, after: number): SuccessRateComparison {
  return { before, after, delta: after - before, improved: after > before };
}
