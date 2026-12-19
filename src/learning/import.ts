import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { canonicalJson, sha256 } from "../shared/hash.js";
import { scrubSecrets } from "../shared/scrub.js";

export type ImportSourceKind = "session" | "git" | "pr" | "review";

export interface ImportRange {
  from?: string;
  to?: string;
}

export interface ImportItem {
  id: string;
  at?: string;
  kind?: string;
  text: string;
}

export interface ImportFailure {
  source: ImportSourceKind;
  id?: string;
  error: string;
}

/** Documented import source; private client formats are deliberately absent (IMP-001). */
export interface ImportSourcePort {
  readonly source: ImportSourceKind;
  describe(): { id: string; source: string; description?: string };
  read(range: ImportRange): Promise<{ items: ImportItem[]; failures: ImportFailure[] }>;
}

export type ImportClassification = "D0" | "D1" | "D2" | "D3";

export interface ClassificationResult {
  classification: ImportClassification;
  detectors: string[];
}

const PRIVATE_KEY = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
const HOME_PATH = /(?:\/Users\/|\/home\/|[A-Z]:\\Users\\)/;

/**
 * Classifies imported text (IMP-003): D3 is never stored, D2 stays local and
 * D1 is the default. Only detector ids are recorded, never the secret itself.
 */
export function classifyImportText(text: string): ClassificationResult {
  if (PRIVATE_KEY.test(text)) return { classification: "D3", detectors: ["private-key"] };
  if (text.trim().length === 0) return { classification: "D0", detectors: [] };
  const detectors: string[] = [];
  if (scrubSecrets(text) !== text) detectors.push("credential-shape");
  if (EMAIL.test(text)) detectors.push("email");
  if (HOME_PATH.test(text)) detectors.push("home-path");
  return detectors.length > 0
    ? { classification: "D2", detectors }
    : { classification: "D1", detectors: [] };
}

export interface PreparedImportItem {
  source: ImportSourceKind;
  sourceId: string;
  contentHash: string;
  classification: "D0" | "D1" | "D2";
  /** D2 may never leave the machine; D0/D1 may be summarized after review. */
  shareable: boolean;
  /** Imported data is never trusted above T2 (IMP-004). */
  trust: "T2";
  /** Imported items are review candidates, never preferences or constraints. */
  conversion: "review-candidate";
  reviewAt: string;
  text: string;
  at?: string;
}

export interface ImportPreview {
  sources: { source: ImportSourceKind; items: number; bytes: number }[];
  period: ImportRange;
  items: number;
  bytes: number;
  secretRisk: { d3: number; d2: number; detectors: string[] };
  failures: ImportFailure[];
}

/** Shows what would be imported without saving anything (IMP-001). */
export async function previewImport(
  sources: readonly ImportSourcePort[],
  range: ImportRange = {},
): Promise<ImportPreview> {
  const perSource: ImportPreview["sources"] = [];
  const detectors = new Set<string>();
  let items = 0;
  let bytes = 0;
  let d3 = 0;
  let d2 = 0;
  const failures: ImportFailure[] = [];
  for (const source of sources) {
    const { items: read, failures: failed } = await source.read(range);
    failures.push(...failed);
    perSource.push({
      source: source.source,
      items: read.length,
      bytes: read.reduce((total, item) => total + Buffer.byteLength(item.text, "utf8"), 0),
    });
    for (const item of read) {
      items += 1;
      bytes += Buffer.byteLength(item.text, "utf8");
      const result = classifyImportText(item.text);
      for (const detector of result.detectors) detectors.add(detector);
      if (result.classification === "D3") d3 += 1;
      if (result.classification === "D2") d2 += 1;
    }
  }
  return {
    sources: perSource,
    period: range,
    items,
    bytes,
    secretRisk: { d3, d2, detectors: [...detectors].sort() },
    failures,
  };
}

/** One-shot consent for a batch import; the per-source gate lives in session/import.ts. */
export interface ExperienceImportConsent {
  grantedBy: string;
  grantedAt: string;
  /** Scope the consent covers, e.g. the repository scope key. */
  scopeKey: string;
  source: ImportSourceKind | "all";
}

function requireConsent(consent: ExperienceImportConsent | undefined): ExperienceImportConsent {
  if (!consent)
    throw new Error("import requires explicit consent (--yes or an interactive prompt)");
  for (const field of ["grantedBy", "grantedAt", "scopeKey"] as const) {
    if (consent[field].trim().length === 0) throw new Error(`consent is missing ${field}`);
  }
  return consent;
}

export interface ImportAudit {
  grantedBy: string;
  grantedAt: string;
  scopeKey: string;
  source: ImportSourceKind | "all";
  range: ImportRange;
  itemCount: number;
  imported: number;
  skipped: number;
  rejected: number;
  failed: number;
}

export interface RunImportOptions {
  sources: readonly ImportSourcePort[];
  range?: ImportRange;
  consent?: ExperienceImportConsent;
  now: string;
  /** Content hashes already processed by earlier runs (resume checkpoint). */
  seen?: Iterable<string>;
  /** Persistence port; by default prepared items stay in the result. */
  save?: (item: PreparedImportItem) => void;
  reviewAfterDays?: number;
}

export interface RunImportResult {
  audit: ImportAudit;
  imported: PreparedImportItem[];
  skipped: { contentHash: string; reason: "duplicate" | "already-processed" }[];
  rejected: { source: ImportSourceKind; id: string; reason: string; detectors: string[] }[];
  failures: ImportFailure[];
  /** Sorted hashes of everything processed; pass back as `seen` to resume. */
  checkpoint: string[];
}

function itemHash(item: ImportItem, source: ImportSourceKind): string {
  return sha256(canonicalJson({ source, text: item.text }));
}

function reviewAt(now: string, days: number): string {
  const ms = Date.parse(now);
  if (Number.isNaN(ms)) throw new Error(`invalid timestamp: ${now}`);
  return new Date(ms + days * 24 * 60 * 60 * 1000).toISOString();
}

/**
 * Runs an import behind consent (IMP-002), classifies and dedupes every item
 * (IMP-003..005) and keeps partial successes when a source fails (IMP-006).
 * Imported content is T2 and only ever becomes a review candidate.
 */
export async function runImport(options: RunImportOptions): Promise<RunImportResult> {
  const consent = requireConsent(options.consent);
  const range = options.range ?? {};
  const prior = new Set(options.seen ?? []);
  const processed = new Set(prior);
  const checkpoint = new Set(processed);
  const imported: PreparedImportItem[] = [];
  const skipped: RunImportResult["skipped"] = [];
  const rejected: RunImportResult["rejected"] = [];
  const failures: ImportFailure[] = [];
  let itemCount = 0;
  const review = reviewAt(options.now, options.reviewAfterDays ?? 30);

  for (const source of options.sources) {
    let read: { items: ImportItem[]; failures: ImportFailure[] };
    try {
      read = await source.read(range);
    } catch (error) {
      failures.push({
        source: source.source,
        error: error instanceof Error ? error.message : String(error),
      });
      continue;
    }
    failures.push(...read.failures);
    for (const item of read.items) {
      itemCount += 1;
      const contentHash = itemHash(item, source.source);
      if (processed.has(contentHash)) {
        skipped.push({
          contentHash,
          reason: prior.has(contentHash) ? "already-processed" : "duplicate",
        });
        continue;
      }
      processed.add(contentHash);
      const classified = classifyImportText(item.text);
      if (classified.classification === "D3") {
        rejected.push({
          source: source.source,
          id: item.id,
          reason: "D3 content is never stored",
          detectors: classified.detectors,
        });
        checkpoint.add(contentHash);
        continue;
      }
      const prepared: PreparedImportItem = {
        source: source.source,
        sourceId: item.id,
        contentHash,
        classification: classified.classification,
        shareable: classified.classification !== "D2",
        trust: "T2",
        conversion: "review-candidate",
        reviewAt: review,
        text: item.text,
        ...(item.at ? { at: item.at } : {}),
      };
      options.save?.(prepared);
      imported.push(prepared);
      checkpoint.add(contentHash);
    }
  }

  return {
    audit: {
      grantedBy: consent.grantedBy,
      grantedAt: consent.grantedAt,
      scopeKey: consent.scopeKey,
      source: consent.source,
      range,
      itemCount,
      imported: imported.length,
      skipped: skipped.length,
      rejected: rejected.length,
      failed: failures.length,
    },
    imported,
    skipped,
    rejected,
    failures,
    checkpoint: [...checkpoint].sort(),
  };
}

export type CommandRunner = (
  command: string,
  args: readonly string[],
  options: { cwd: string },
) => string;

const defaultRunner: CommandRunner = (command, args, options) =>
  execFileSync(command, [...args], {
    cwd: options.cwd,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });

function parseGitLog(output: string): ImportItem[] {
  return output
    .split("\x1e")
    .map((record) => record.trim())
    .filter((record) => record.length > 0)
    .flatMap((record) => {
      const [hash, at, body] = record.split("\x1f");
      if (!hash) return [];
      return [{ id: hash, ...(at ? { at } : {}), kind: "commit", text: body ?? "" }];
    });
}

/** Read-only git history source; it never rewrites the repository (IMP-001). */
export function createGitHistorySource(options: {
  cwd: string;
  run?: CommandRunner;
  limit?: number;
}): ImportSourcePort {
  const run = options.run ?? defaultRunner;
  return {
    source: "git",
    describe: () => ({
      id: "git-history",
      source: "git",
      description: "git log (read-only, documented)",
    }),
    async read(range) {
      const args = [
        "log",
        "--no-color",
        `--max-count=${options.limit ?? 200}`,
        "--format=%H%x1f%aI%x1f%B%x1e",
        ...(range.from ? [`--since=${range.from}`] : []),
        ...(range.to ? [`--until=${range.to}`] : []),
      ];
      try {
        return { items: parseGitLog(run("git", args, { cwd: options.cwd })), failures: [] };
      } catch (error) {
        return {
          items: [],
          failures: [
            { source: "git", error: error instanceof Error ? error.message : String(error) },
          ],
        };
      }
    },
  };
}

/**
 * PR and review source through the existing `gh` CLI authentication. It never
 * reads credential files and never writes to GitHub (IMP-001, task 1.3).
 */
export function createGitHubSource(options: {
  kind: "pr" | "review";
  cwd: string;
  run?: CommandRunner;
  limit?: number;
}): ImportSourcePort {
  const run = options.run ?? defaultRunner;
  return {
    source: options.kind,
    describe: () => ({
      id: `gh-${options.kind}`,
      source: options.kind,
      description: `gh ${options.kind} list JSON (existing auth, never read directly)`,
    }),
    async read(range) {
      const fields =
        options.kind === "pr" ? "number,title,body,mergedAt,author" : "number,title,reviews";
      const args = [
        "pr",
        "list",
        "--state",
        options.kind === "pr" ? "merged" : "all",
        "--limit",
        String(options.limit ?? 50),
        "--json",
        fields,
      ];
      try {
        const rows = JSON.parse(run("gh", args, { cwd: options.cwd })) as Record<string, unknown>[];
        const items: ImportItem[] = [];
        for (const row of rows) {
          const number = row.number;
          const at = typeof row.mergedAt === "string" ? row.mergedAt : undefined;
          if (at && !inRange(at, range)) continue;
          const text =
            options.kind === "pr"
              ? `#${number} ${String(row.title ?? "")}\n${String(row.body ?? "")}`
              : `#${number} ${String(row.title ?? "")}\n${JSON.stringify(row.reviews ?? [])}`;
          items.push({ id: String(number), ...(at ? { at } : {}), kind: options.kind, text });
        }
        return { items, failures: [] };
      } catch (error) {
        return {
          items: [],
          failures: [
            {
              source: options.kind,
              error: error instanceof Error ? error.message : String(error),
            },
          ],
        };
      }
    },
  };
}

function inRange(at: string, range: ImportRange): boolean {
  const ms = Date.parse(at);
  if (Number.isNaN(ms)) return true;
  if (range.from && ms < Date.parse(range.from)) return false;
  if (range.to && ms > Date.parse(range.to)) return false;
  return true;
}

const sessionExportSchema = z.object({
  sessionId: z.string(),
  at: z.string().optional(),
  task: z.object({ title: z.string(), goal: z.string().optional() }).optional(),
  decisions: z.array(z.object({ text: z.string() })).optional(),
  openTasks: z.array(z.object({ text: z.string() })).optional(),
  changedFiles: z.array(z.object({ path: z.string() })).optional(),
});

/**
 * Session snapshots or official exports from a directory. Only the documented
 * JSON shape is accepted; private client formats are reported as unsupported
 * and never break the rest of the import (IMP-001).
 */
export function createSessionExportSource(options: {
  directory: string;
  readFile?: (path: string) => string;
}): ImportSourcePort {
  const read = options.readFile ?? ((path: string) => readFileSync(path, "utf8"));
  return {
    source: "session",
    describe: () => ({
      id: "session-export",
      source: "session",
      description: "Session snapshots / official exports (documented JSON)",
    }),
    async read() {
      const items: ImportItem[] = [];
      const failures: ImportFailure[] = [];
      let files: string[];
      try {
        files = readdirSync(options.directory)
          .filter((file) => file.endsWith(".json"))
          .sort();
      } catch (error) {
        return {
          items: [],
          failures: [
            {
              source: "session",
              error: error instanceof Error ? error.message : String(error),
            },
          ],
        };
      }
      for (const file of files) {
        try {
          const parsed = sessionExportSchema.parse(JSON.parse(read(join(options.directory, file))));
          const lines = [
            ...(parsed.task ? [`Task: ${parsed.task.title}`] : []),
            ...(parsed.task?.goal ? [`Goal: ${parsed.task.goal}`] : []),
            ...(parsed.decisions ?? []).map((decision) => `Decision: ${decision.text}`),
            ...(parsed.openTasks ?? []).map((task) => `Open: ${task.text}`),
            ...(parsed.changedFiles ?? []).map((file) => `Changed: ${file.path}`),
          ];
          items.push({
            id: parsed.sessionId,
            ...(parsed.at ? { at: parsed.at } : {}),
            kind: "session",
            text: lines.join("\n"),
          });
        } catch {
          failures.push({
            source: "session",
            id: file,
            error: "unsupported session export format (experimental, not supported)",
          });
        }
      }
      return { items, failures };
    },
  };
}
