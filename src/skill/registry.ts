import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { z } from "zod";
import { sha256 } from "../shared/hash.js";
import {
  type ApprovalBinding,
  approvalBindingMismatch,
  type SkillVersionRecord,
  skillIdSchema,
} from "./record.js";
import { renderSkillMd } from "./skill-md.js";

export const SKILL_MANIFEST_FILE = "schnee-skills.json";
export const SKILL_ENTRY_FILE = "SKILL.md";

/**
 * How the client receives skills (SKL-012): managed MCP load can revalidate
 * before load and execution; a native Agent Skills export cannot.
 */
export type SkillDelivery = "managed" | "native-compat";

/**
 * Capabilities a client that cannot revalidate may receive. Anything else -
 * scripts, network, agents, unknown values (DATA-AC-03) - is refused.
 */
const COMPAT_SAFE_CAPABILITIES: ReadonlySet<string> = new Set(["read-files"]);

/**
 * Why a skill cannot be delivered to a client that cannot revalidate
 * (SKL-012), or undefined when it is safe. R2 always needs the managed path.
 */
export function nativeCompatBlocker(record: SkillVersionRecord): string | undefined {
  if (record.risk === "R2") return "client cannot revalidate; R2 skill refused";
  const unsafe = [...new Set(record.capabilities)]
    .filter((capability) => !COMPAT_SAFE_CAPABILITIES.has(capability))
    .sort();
  if (unsafe.length > 0) {
    return `client cannot revalidate; capabilities refused: ${unsafe.join(", ")}`;
  }
  return undefined;
}

export interface RegistryEntry {
  record: SkillVersionRecord;
  approval?: ApprovalBinding;
}

/** In-memory view of skill versions. Durable state lives in Git in the full design. */
export class SkillRegistry {
  private readonly entries = new Map<string, RegistryEntry>();

  register(record: SkillVersionRecord, approval?: ApprovalBinding): void {
    const id = skillIdSchema.safeParse(record.id);
    if (!id.success)
      throw new Error(`invalid skill id "${record.id}": ${id.error.issues[0]?.message}`);
    this.entries.set(`${record.id}@${record.version}`, {
      record,
      ...(approval ? { approval } : {}),
    });
  }

  get(id: string, version: number): RegistryEntry | undefined {
    return this.entries.get(`${id}@${version}`);
  }

  list(scopeKey: string): RegistryEntry[] {
    return [...this.entries.values()]
      .filter((entry) => entry.record.scopeKey === scopeKey)
      .sort((a, b) =>
        a.record.id !== b.record.id
          ? a.record.id < b.record.id
            ? -1
            : 1
          : b.record.version - a.record.version,
      );
  }
}

const exportEntrySchema = z.object({
  // The id becomes a directory name during cleanup: no separators or dots.
  id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/, "skill ids cannot contain path separators"),
  version: z.number().int().nonnegative(),
  lineageId: z.string().min(1),
  contentHash: z.string().min(1),
  manifestDigest: z.string().min(1),
  approvalId: z.string().min(1),
  fileHash: z.string().min(1),
  exportedAt: z.string().min(1),
});

const exportManifestSchema = z.object({
  schemaVersion: z.literal(1),
  scopeKey: z.string().min(1),
  generatedAt: z.string().min(1),
  entries: z.array(exportEntrySchema),
});

export type SkillExportEntry = z.infer<typeof exportEntrySchema>;
export type SkillExportManifest = z.infer<typeof exportManifestSchema>;

export interface ExportableSkill {
  record: SkillVersionRecord;
  approval: ApprovalBinding;
}

export interface SelectExportableOptions {
  entries: readonly RegistryEntry[];
  scopeKey: string;
  /** Resolved authority check (principal grants); must be explicit. */
  isAuthorized: (record: SkillVersionRecord) => boolean;
  now?: string;
}

/**
 * Active, approved, unexpired and authorized skills only, one per lineage
 * (highest version). Anything ambiguous is skipped (SKILL-040, fail closed).
 */
export function selectExportableSkills(options: SelectExportableOptions): {
  exportable: ExportableSkill[];
  skipped: { id: string; reason: string }[];
} {
  const nowMs = Date.parse(options.now ?? new Date().toISOString());
  const skipped: { id: string; reason: string }[] = [];
  const byLineage = new Map<string, ExportableSkill>();

  for (const entry of options.entries) {
    const { record, approval } = entry;
    if (record.scopeKey !== options.scopeKey) {
      skipped.push({ id: record.id, reason: "out of scope" });
      continue;
    }
    if (record.status !== "active") {
      skipped.push({ id: record.id, reason: `status ${record.status}` });
      continue;
    }
    if (!approval) {
      skipped.push({ id: record.id, reason: "missing approval" });
      continue;
    }
    const mismatch = approvalBindingMismatch(record, approval, nowMs);
    if (mismatch) {
      skipped.push({ id: record.id, reason: mismatch });
      continue;
    }
    if (!options.isAuthorized(record)) {
      skipped.push({ id: record.id, reason: "unauthorized" });
      continue;
    }
    const current = byLineage.get(record.lineageId);
    if (!current || record.version > current.record.version) {
      if (current) {
        skipped.push({
          id: current.record.id,
          reason: `superseded by ${record.id} v${record.version}`,
        });
      }
      byLineage.set(record.lineageId, { record, approval });
    } else {
      skipped.push({
        id: record.id,
        reason: `older than ${current.record.id} v${current.record.version}`,
      });
    }
  }
  return { exportable: [...byLineage.values()], skipped };
}

/**
 * Resolves a path the way the OS would: components are walked left to right,
 * existing ones are realpath'd (so `link/../x` follows the link first) and
 * missing ones are kept as written. No lexical `..` folding happens before
 * symlink resolution.
 */
function canonicalPath(path: string): string {
  const absolute = isAbsolute(path) ? path : resolve(path);
  let current: string = sep;
  for (const part of absolute.split(sep)) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      current = dirname(current);
      continue;
    }
    const next = join(current, part);
    current = existsSync(next) ? realpathSync(next) : next;
  }
  return current;
}

function isInside(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/**
 * SKILL-041: an export target must be one of the client-configured
 * directories (or inside one). Symlinks are resolved before comparing and the
 * containment check is component-based (`relative`), so a shared prefix or the
 * filesystem root are handled correctly.
 *
 * The check and the later write are not atomic (TOCTOU); the symlink guards at
 * write time narrow the window, and the export directory is expected to be
 * controlled by the client configuration.
 */
export function isAllowedExportDir(targetDir: string, allowedDirs: readonly string[]): boolean {
  const target = canonicalPath(targetDir);
  return allowedDirs.some((allowed) => isInside(canonicalPath(allowed), target));
}

/** A repository-controlled path could be a symlink pointing outside the target. */
function isSymlink(path: string): boolean {
  return lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() ?? false;
}

export interface ExportActiveSkillsOptions extends Omit<SelectExportableOptions, "entries"> {
  registry: SkillRegistry;
  targetDir: string;
  /** SKILL-041: explicit client-configured directories; the export fails outside them. */
  allowedDirs?: readonly string[];
  /** Renders the SKILL.md body; defaults to a manifest summary. */
  renderSkill?: (record: SkillVersionRecord) => string;
  /** Compute the outcome without writing, removing or updating the manifest. */
  dryRun?: boolean;
  /**
   * Delivery mode; defaults to "managed" (MCP load with revalidation). In
   * "native-compat" mode the client cannot revalidate, so skills that are not
   * read-only (or are R2) are skipped and reported instead of being exported
   * (`nativeCompatBlocker`). A custom renderSkill must not emit executable
   * content or allowed-tools in that mode.
   */
  delivery?: SkillDelivery;
  /** Restrict the export to these skill ids; stale cleanup still applies. */
  onlyIds?: readonly string[];
}

export interface ExportOutcome {
  written: string[];
  removed: string[];
  skipped: { id: string; reason: string }[];
  manifestPath: string;
  entries: SkillExportEntry[];
}

function readManifest(targetDir: string): SkillExportManifest | undefined {
  const path = join(targetDir, SKILL_MANIFEST_FILE);
  // A symlinked manifest could feed cleanup entries from outside the target.
  if (!existsSync(path) || isSymlink(path)) return undefined;
  return exportManifestSchema.parse(JSON.parse(readFileSync(path, "utf8")));
}

function defaultRender(record: SkillVersionRecord): string {
  // Standard frontmatter only (SKL-001): control data lives in the sidecar.
  const description = [
    `${record.name} skill.`,
    record.appliesWhen.length > 0 ? `Applies when: ${record.appliesWhen.join("; ")}.` : "",
    record.notAppliesWhen.length > 0
      ? `Does not apply when: ${record.notAppliesWhen.join("; ")}.`
      : "",
  ]
    .filter(Boolean)
    .join(" ")
    .slice(0, 1024);
  return renderSkillMd({ name: record.name, description }, `# ${record.name}\n`);
}

/**
 * Writes only exportable skills plus a manifest, and removes files this tool
 * exported earlier when they stop being exportable (revoked skills must not
 * stay in a client load path). Foreign files are never overwritten.
 */
export function exportActiveSkills(options: ExportActiveSkillsOptions): ExportOutcome {
  if (
    options.allowedDirs !== undefined &&
    !isAllowedExportDir(options.targetDir, options.allowedDirs)
  ) {
    throw new Error(
      `export target ${options.targetDir} is not one of the configured directories: ${options.allowedDirs.join(", ")}`,
    );
  }
  const now = options.now ?? new Date().toISOString();
  const delivery = options.delivery ?? "managed";
  if (delivery !== "managed" && delivery !== "native-compat") {
    throw new Error(`unknown delivery mode: ${String(delivery)}`);
  }
  const manifestPath = join(options.targetDir, SKILL_MANIFEST_FILE);
  // Refused in a dry run too: the preview would otherwise pretend there is no manifest.
  if (isSymlink(manifestPath) || isSymlink(`${manifestPath}.tmp`)) {
    throw new Error(`${manifestPath} is a symbolic link; refusing to write the manifest`);
  }
  const targetRoot = canonicalPath(options.targetDir);
  const previous = readManifest(options.targetDir);
  const selection = selectExportableSkills({
    entries: options.registry.list(options.scopeKey),
    scopeKey: options.scopeKey,
    isAuthorized: options.isAuthorized,
    now,
  });
  const onlyIds = options.onlyIds ? new Set(options.onlyIds) : undefined;
  const exportable = onlyIds
    ? selection.exportable.filter((entry) => onlyIds.has(entry.record.id))
    : selection.exportable;
  const skipped = onlyIds
    ? selection.skipped.filter((entry) => onlyIds.has(entry.id))
    : selection.skipped;
  if (!options.dryRun) mkdirSync(options.targetDir, { recursive: true, mode: 0o700 });

  const render = options.renderSkill ?? defaultRender;
  const entries: SkillExportEntry[] = [];
  const written: string[] = [];
  const removed: string[] = [];

  for (const { record, approval } of exportable) {
    if (delivery === "native-compat") {
      const blocker = nativeCompatBlocker(record);
      if (blocker) {
        skipped.push({ id: record.id, reason: blocker });
        continue;
      }
    }
    const directory = join(options.targetDir, record.id);
    const path = join(directory, SKILL_ENTRY_FILE);
    if (!isInside(targetRoot, canonicalPath(directory))) {
      skipped.push({ id: record.id, reason: "outside the export directory" });
      continue;
    }
    if (isSymlink(directory) || isSymlink(path)) {
      skipped.push({ id: record.id, reason: "symbolic link in the export path" });
      continue;
    }
    let body: string;
    try {
      body = render(record);
    } catch (error) {
      // One unrenderable skill must not abort the whole export.
      skipped.push({
        id: record.id,
        reason: `not renderable: ${error instanceof Error ? error.message : String(error)}`,
      });
      continue;
    }
    const fileHash = sha256(body);
    if (existsSync(path)) {
      const existing = sha256(readFileSync(path, "utf8"));
      const managed = previous?.entries.some(
        (entry) => entry.id === record.id && entry.fileHash === existing,
      );
      if (existing !== fileHash && !managed) {
        skipped.push({ id: record.id, reason: "foreign file" });
        continue;
      }
    }
    if (!options.dryRun) {
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      writeFileSync(path, body, { mode: 0o600 });
    }
    written.push(record.id);
    entries.push({
      id: record.id,
      version: record.version,
      lineageId: record.lineageId,
      contentHash: record.contentHash,
      manifestDigest: record.manifestDigest,
      approvalId: approval.approvalId,
      fileHash,
      exportedAt: now,
    });
  }

  for (const stale of previous?.entries ?? []) {
    if (entries.some((entry) => entry.id === stale.id)) continue;
    const directory = join(options.targetDir, stale.id);
    const path = join(directory, SKILL_ENTRY_FILE);
    if (!isInside(targetRoot, canonicalPath(directory))) {
      skipped.push({ id: stale.id, reason: "outside the export directory; left in place" });
      continue;
    }
    if (isSymlink(directory) || isSymlink(path)) {
      skipped.push({ id: stale.id, reason: "symbolic link in the export path; left in place" });
      continue;
    }
    if (!existsSync(path)) continue;
    if (sha256(readFileSync(path, "utf8")) !== stale.fileHash) {
      skipped.push({ id: stale.id, reason: "stale file was modified; left in place" });
      continue;
    }
    if (!options.dryRun) {
      rmSync(path);
      rmSync(directory, { recursive: true, force: true });
    }
    removed.push(stale.id);
  }

  if (!options.dryRun) {
    const manifest: SkillExportManifest = {
      schemaVersion: 1,
      scopeKey: options.scopeKey,
      generatedAt: now,
      entries,
    };
    const temporary = `${manifestPath}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });
    renameSync(temporary, manifestPath);
  }

  return { written, removed, skipped, manifestPath, entries };
}

export interface ExportVerification {
  ok: boolean;
  violations: string[];
  entries: SkillExportEntry[];
}

/** Audits a client load path: every SKILL.md must be manifested and unchanged. */
export function verifySkillExport(targetDir: string): ExportVerification {
  const violations: string[] = [];
  if (!existsSync(targetDir)) return { ok: true, violations, entries: [] };
  const manifest = readManifest(targetDir);
  const entries = manifest?.entries ?? [];
  const manifested = new Set(entries.map((entry) => entry.id));

  for (const entry of entries) {
    const path = join(targetDir, entry.id, SKILL_ENTRY_FILE);
    if (!existsSync(path)) {
      violations.push(`${entry.id}: manifested file is missing`);
      continue;
    }
    if (sha256(readFileSync(path, "utf8")) !== entry.fileHash) {
      violations.push(`${entry.id}: file changed after export`);
    }
  }

  for (const child of readdirSync(targetDir, { withFileTypes: true })) {
    if (!child.isDirectory()) continue;
    if (!manifested.has(child.name)) {
      violations.push(`${child.name}: not in the manifest (unapproved skill in the load path)`);
    }
  }

  return { ok: violations.length === 0, violations, entries };
}
