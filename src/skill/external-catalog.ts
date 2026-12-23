import { z } from "zod";
import { sha256 } from "../shared/hash.js";
import {
  computeArtifactDigest,
  computeContentHash,
  computeManifestDigest,
  type SkillVersionRecord,
} from "./record.js";
import { analyzeSkillContent, type StaticAnalysisResult } from "./static-analysis.js";

/** Licenses an imported skill may carry; anything else is refused (REG-004). */
export const DEFAULT_LICENSE_ALLOWLIST = [
  "0BSD",
  "Apache-2.0",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "CC0-1.0",
  "ISC",
  "MIT",
  "MPL-2.0",
  "Unlicense",
] as const;

/**
 * One catalog entry. Popularity fields (stars, downloads) are deliberately
 * absent: they are stripped on parse and never become an approval basis
 * (REG-006).
 */
export const catalogEntrySchema = z.object({
  name: z.string().min(1),
  version: z.string().min(1),
  /** Relative path inside the catalog origin. */
  path: z.string().min(1),
  /** sha256 of the fetched content (integrity, not authenticity). */
  hash: z.string().regex(/^[a-f0-9]{64}$/),
  author: z.string().optional(),
  commit: z.string().optional(),
  license: z.string().optional(),
  description: z.string().optional(),
});

export type CatalogEntry = z.infer<typeof catalogEntrySchema>;

export const catalogIndexSchema = z.object({
  schemaVersion: z.literal(1),
  origin: z.string().url(),
  skills: z.array(z.unknown()),
});

export interface CatalogValidationResult {
  origin: string;
  accepted: CatalogEntry[];
  rejected: { name: string; reason: string }[];
}

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const SCHEME = /^[a-z][a-z0-9+.-]*:/i;

/** A relative path with no scheme, backslash, dot segments or empty segments. */
export function isSafeRelativePath(path: string): boolean {
  if (path.length === 0 || path.startsWith("/") || SCHEME.test(path) || path.includes("\\")) {
    return false;
  }
  return path
    .split("/")
    .every((segment) => segment.length > 0 && segment !== "." && segment !== "..");
}

/**
 * Validates `index.json` (REG-001). A malformed index throws; individual bad
 * entries are rejected with a reason while valid ones are kept. The returned
 * hash proves integrity inside one catalog, not authenticity.
 */
export function validateCatalogIndex(raw: unknown): CatalogValidationResult {
  const parsed = catalogIndexSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`invalid catalog index: ${parsed.error.issues[0]?.message ?? "schema"}`);
  }
  const origin = new URL(parsed.data.origin);
  if (origin.protocol !== "https:") {
    throw new Error(`invalid catalog index: origin must be https, got ${origin.protocol}`);
  }

  const accepted: CatalogEntry[] = [];
  const rejected: { name: string; reason: string }[] = [];
  const seen = new Set<string>();
  parsed.data.skills.forEach((rawEntry, position) => {
    const entry = catalogEntrySchema.safeParse(rawEntry);
    const label =
      rawEntry !== null && typeof rawEntry === "object" && "name" in rawEntry
        ? String((rawEntry as { name: unknown }).name)
        : `#${position}`;
    if (!entry.success) {
      rejected.push({ name: label, reason: entry.error.issues[0]?.message ?? "invalid entry" });
      return;
    }
    const value = entry.data;
    if (!NAME.test(value.name)) {
      rejected.push({ name: value.name, reason: "unsafe skill name" });
      return;
    }
    if (seen.has(value.name)) {
      rejected.push({ name: value.name, reason: "duplicate skill name" });
      return;
    }
    if (!isSafeRelativePath(value.path)) {
      rejected.push({ name: value.name, reason: `unsafe path: ${value.path}` });
      return;
    }
    const resolved = new URL(value.path, origin);
    if (resolved.origin !== origin.origin) {
      rejected.push({ name: value.name, reason: `cross-origin path: ${resolved.origin}` });
      return;
    }
    seen.add(value.name);
    accepted.push(value);
  });
  return { origin: origin.origin, accepted, rejected };
}

/** Injected network boundary; tests use fixtures, production uses the MCP/HTTP client. */
export interface CatalogFetcher {
  fetchText(url: string): Promise<string>;
}

export interface ExternalSkillProvenance {
  catalogUrl: string;
  author?: string;
  version: string;
  commit?: string;
  contentHash: string;
  license: string;
  fetchedAt: string;
}

export interface InstalledExternalSkill {
  name: string;
  /** Always quarantined on import; activation needs review and human approval (REG-002). */
  status: "quarantined";
  /** Static inspection only: imported content is never executed. */
  executable: false;
  content: string;
  /** Static analysis findings; they inform the review, quarantine still applies. */
  analysis: StaticAnalysisResult;
  provenance: ExternalSkillProvenance;
}

export interface InstallExternalSkillOptions {
  catalogOrigin: string;
  entry: CatalogEntry;
  fetcher: CatalogFetcher;
  now: string;
  licenseAllowlist?: readonly string[];
}

/**
 * Fetches, verifies and quarantines one catalog entry (REG-001..004). It never
 * activates the skill and never runs its scripts.
 */
export async function installExternalSkill(
  options: InstallExternalSkillOptions,
): Promise<InstalledExternalSkill> {
  const origin = new URL(options.catalogOrigin);
  if (origin.protocol !== "https:") throw new Error("catalog origin must be https");
  if (!isSafeRelativePath(options.entry.path)) {
    throw new Error(`unsafe path: ${options.entry.path}`);
  }
  const url = new URL(options.entry.path, origin);
  if (url.origin !== origin.origin) throw new Error(`cross-origin path: ${url.origin}`);

  const license = options.entry.license?.trim();
  const allowlist = options.licenseAllowlist ?? DEFAULT_LICENSE_ALLOWLIST;
  if (!license) throw new Error(`license is missing for ${options.entry.name}: import refused`);
  if (!allowlist.includes(license)) {
    throw new Error(`license ${license} is not compatible: import refused`);
  }

  const content = await options.fetcher.fetchText(url.toString());
  const contentHash = sha256(content);
  if (contentHash !== options.entry.hash) {
    throw new Error(
      `hash mismatch for ${options.entry.name}: expected ${options.entry.hash}, got ${contentHash}`,
    );
  }

  return {
    name: options.entry.name,
    status: "quarantined",
    executable: false,
    content,
    analysis: analyzeSkillContent(content),
    provenance: {
      catalogUrl: url.toString(),
      ...(options.entry.author ? { author: options.entry.author } : {}),
      version: options.entry.version,
      ...(options.entry.commit ? { commit: options.entry.commit } : {}),
      contentHash,
      license,
      fetchedAt: options.now,
    },
  };
}

export interface UpdatePinnedSkillOptions {
  installed: InstalledExternalSkill;
  entry: CatalogEntry;
  fetcher: CatalogFetcher;
  now: string;
  /** Upstream changes never apply silently; an explicit update starts a review (REG-003). */
  explicit: boolean;
  licenseAllowlist?: readonly string[];
}

export interface UpdatePinnedSkillResult {
  updated: boolean;
  skill: InstalledExternalSkill;
  reviewRequired: boolean;
}

/** Keeps the pinned version unless an explicit update fetches a new one. */
export async function updatePinnedSkill(
  options: UpdatePinnedSkillOptions,
): Promise<UpdatePinnedSkillResult> {
  if (!options.explicit) {
    return { updated: false, skill: options.installed, reviewRequired: false };
  }
  if (
    options.entry.version === options.installed.provenance.version &&
    options.entry.hash === options.installed.provenance.contentHash
  ) {
    return { updated: false, skill: options.installed, reviewRequired: false };
  }
  const skill = await installExternalSkill({
    catalogOrigin: new URL(options.installed.provenance.catalogUrl).origin,
    entry: options.entry,
    fetcher: options.fetcher,
    now: options.now,
    ...(options.licenseAllowlist ? { licenseAllowlist: options.licenseAllowlist } : {}),
  });
  return { updated: true, skill, reviewRequired: true };
}

export interface QuarantinedRecordOptions {
  id: string;
  lineageId: string;
  scopeKey: string;
  now: string;
  risk?: "R0" | "R1" | "R2";
}

/**
 * Bridges an import to the existing quarantine/approval flow (REG-002): the
 * record starts quarantined and the lifecycle requires a human to activate it.
 */
export function toQuarantinedSkillRecord(
  installed: InstalledExternalSkill,
  options: QuarantinedRecordOptions,
): SkillVersionRecord {
  const risk = options.risk ?? "R2";
  const files = [{ path: "SKILL.md", sha256: installed.provenance.contentHash, mode: 0o600 }];
  const contentHash = computeContentHash(files);
  const artifactDigest = computeArtifactDigest(files, options.lineageId);
  const manifestDigest = computeManifestDigest(
    artifactDigest,
    {
      scopeKey: options.scopeKey,
      classification: "D1",
      risk,
      capabilities: [],
      appliesWhen: [],
      notAppliesWhen: [],
      requires: [],
      conflictsWith: [],
      revocationRefs: [],
    },
    options.lineageId,
  );
  return {
    id: options.id,
    lineageId: options.lineageId,
    name: installed.name,
    version: 1,
    status: "quarantined",
    statusVersion: 1,
    approvalEpoch: 0,
    contentHash,
    manifestDigest,
    classification: "D1",
    risk,
    capabilities: [],
    scopeKey: options.scopeKey,
    appliesWhen: [],
    notAppliesWhen: [],
    requires: [],
    conflictsWith: [],
    generatedByPrincipalId: "external-registry",
    history: [
      {
        at: options.now,
        to: "quarantined",
        version: 1,
        contentHash,
        actor: { type: "system", id: "external-registry" },
        reason: `imported from ${installed.provenance.catalogUrl}`,
      },
    ],
  };
}
