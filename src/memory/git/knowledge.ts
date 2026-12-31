import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { subjectGovernanceState } from "../../governance/chain.js";
import { evaluateGovernanceTrust } from "../../governance/watermark.js";
import { scopeKeyOf } from "../../shared/config.js";
import { canonicalJson, contentHash, sha256 } from "../../shared/hash.js";
import type { KnowledgeRecord } from "../../shared/schemas.js";
import { migrateKnowledgeRecord } from "./migrate-record.js";
import { resolveSchneePath } from "./paths.js";

export function knowledgeRecordContentHash(
  record: Omit<KnowledgeRecord, "contentHash"> & Partial<Pick<KnowledgeRecord, "contentHash">>,
): string {
  // Approval pointer is attached after manifest binding; artifact hash excludes it.
  const { contentHash: _ignored, approvalRef: _approvalRef, ...body } = record;
  return contentHash(body);
}

/**
 * Knowledge artifact identity: statement + normalized text.
 * Mirrors Skill's computeContentHash but for a single record's semantic content.
 */
export function computeKnowledgeArtifactDigest(record: {
  statement: string;
  text: { normalized: string };
}): string {
  return contentHash({ statement: record.statement, normalizedText: record.text.normalized });
}

/** Governance fields bound in the knowledge manifest (version excluded per GOV-011). */
export interface KnowledgeManifestGovernance {
  scopeKey: string;
  classification: "D0" | "D1" | "D2";
  risk: "R0" | "R1" | "R2";
  appliesWhen: readonly string[];
  notAppliesWhen: readonly string[];
}

/**
 * Approval identity for knowledge: artifactDigest + governance fields.
 * `version` is deliberately excluded (it is metadata, not content) per GOV-011.
 * Arrays are sorted for deterministic output.
 */
export function computeKnowledgeManifestDigest(
  artifactDigest: string,
  governance: KnowledgeManifestGovernance,
): string {
  return sha256(
    canonicalJson({
      artifactDigest,
      governance: {
        scopeKey: governance.scopeKey,
        classification: governance.classification,
        risk: governance.risk,
        appliesWhen: [...governance.appliesWhen].sort(),
        notAppliesWhen: [...governance.notAppliesWhen].sort(),
      },
    }),
  );
}

export function assertKnowledgeContentHash(record: KnowledgeRecord): void {
  const expected = knowledgeRecordContentHash(record);
  if (record.contentHash !== expected) {
    throw new Error(`knowledge contentHash mismatch for ${record.id}`);
  }
}

export function listKnowledgeRecordPaths(cwd: string): string[] {
  const root = resolveSchneePath(cwd, "knowledge");
  if (!existsSync(root)) return [];
  const paths: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && entry.name.endsWith(".json")) paths.push(full);
    }
  };
  walk(root);
  return paths.sort();
}

export function readKnowledgeRecord(path: string): KnowledgeRecord {
  const raw = JSON.parse(readFileSync(path, "utf8")) as unknown;
  // GOV-008: migrate older schema versions in memory before validation.
  const record = migrateKnowledgeRecord(raw);
  assertKnowledgeContentHash(record);
  return record;
}

/** A detected divergence among knowledge records sharing the same id+version. */
export interface KnowledgeDivergence {
  id: string;
  version: number;
  /** Absolute paths of all files claiming this id+version. */
  paths: string[];
  /** Distinct contentHash values found across those files (>1 means conflict). */
  distinctHashes: number;
}

/**
 * Detects divergent knowledge records by reading each file's id/version/contentHash.
 *
 * Unlike path-based grouping, this catches real Git-merge divergence where two
 * branches wrote different content for the same logical record but the filesystem
 * kept both under slightly different names or directories.
 *
 * Records that fail to parse are silently skipped (they surface as sync errors).
 */
export function detectDivergentKnowledgeRecords(cwd: string): KnowledgeDivergence[] {
  const root = resolveSchneePath(cwd, "knowledge");
  if (!existsSync(root)) return [];

  // Group by content-level identity, not path-derived identity.
  const byKey = new Map<string, { paths: Set<string>; hashes: Set<string> }>();

  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile() && entry.name.endsWith(".json")) {
        try {
          const raw = JSON.parse(readFileSync(full, "utf8")) as unknown;
          // GOV-008: migrate older schema versions before grouping.
          const record = migrateKnowledgeRecord(raw);
          const key = `${record.id}@${record.version}`;
          const bucket = byKey.get(key) ?? { paths: new Set<string>(), hashes: new Set<string>() };
          bucket.paths.add(full);
          bucket.hashes.add(record.contentHash);
          byKey.set(key, bucket);
        } catch {
          // Unparseable or invalid records are not divergence — they will
          // surface as errors when sync tries to read them.
        }
      }
    }
  };
  walk(root);

  const divergent: KnowledgeDivergence[] = [];
  for (const [key, bucket] of byKey) {
    // Divergence: more than one file claims the same id+version AND they
    // disagree on content (different contentHash). If all copies share the
    // same hash it is a benign duplicate, not a conflict.
    if (bucket.paths.size > 1 && bucket.hashes.size > 1) {
      const atIndex = key.lastIndexOf("@");
      divergent.push({
        id: key.slice(0, atIndex),
        version: Number.parseInt(key.slice(atIndex + 1), 10),
        paths: [...bucket.paths].sort(),
        distinctHashes: bucket.hashes.size,
      });
    }
  }
  return divergent;
}

/** Maps record scope and governance to indexer visibility. */
export function searchIndexStatus(
  cwd: string,
  record: KnowledgeRecord,
): "active" | "revoked" | "quarantined" {
  const scopeKey = scopeKeyOf(record.scope);
  const trust = evaluateGovernanceTrust(cwd, scopeKey);
  if (trust.level === "rollback" || trust.level === "unverified") {
    return "quarantined";
  }
  const artifactDigest = computeKnowledgeArtifactDigest(record);
  const manifestDigest = computeKnowledgeManifestDigest(artifactDigest, {
    scopeKey,
    classification: record.classification,
    risk: record.risk,
    appliesWhen: record.applicability?.appliesWhen ?? [],
    notAppliesWhen: record.applicability?.notAppliesWhen ?? [],
  });
  const governed = subjectGovernanceState(cwd, scopeKey, {
    type: "knowledge",
    id: record.id,
    version: record.version,
    contentHash: record.contentHash,
    manifestDigest,
  });
  if (governed === "revoked" || record.status === "revoked") return "revoked";
  if (record.status !== "active") return "quarantined";
  if (governed !== "approved") return "quarantined";
  if (record.approvalRef === undefined) return "quarantined";
  return "active";
}
