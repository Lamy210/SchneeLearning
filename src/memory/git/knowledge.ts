import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { subjectGovernanceState } from "../../governance/chain.js";
import { evaluateGovernanceTrust } from "../../governance/watermark.js";
import { scopeKeyOf } from "../../shared/config.js";
import { canonicalJson, contentHash, sha256 } from "../../shared/hash.js";
import { type KnowledgeRecord, knowledgeRecordSchema } from "../../shared/schemas.js";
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
  const record = knowledgeRecordSchema.parse(raw);
  assertKnowledgeContentHash(record);
  return record;
}

/**
 * Detects divergent knowledge records: multiple files for the same id+version.
 * This can happen after a Git merge that preserved both branches' copies.
 * Returns an array of `{ id, version, paths }` for each conflicting set.
 */
export function detectDivergentKnowledgeRecords(
  cwd: string,
): { id: string; version: number; paths: string[] }[] {
  const root = resolveSchneePath(cwd, "knowledge");
  if (!existsSync(root)) return [];
  const byKey = new Map<string, string[]>();
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && entry.name.endsWith(".json")) {
        // Path layout: .schnee/knowledge/<kind>/<id>/<version>.json
        const rel = full.slice(root.length + 1).split("/");
        // rel = [<kind>, <id>, <version>.json]
        if (rel.length >= 3) {
          const id = rel[1];
          const versionStr = rel[2]?.replace(/\.json$/, "");
          const version = Number.parseInt(versionStr ?? "", 10);
          if (id !== undefined && Number.isFinite(version)) {
            const key = `${id}@${version}`;
            const existing = byKey.get(key) ?? [];
            existing.push(full);
            byKey.set(key, existing);
          }
        }
      }
    }
  };
  walk(root);
  const divergent: { id: string; version: number; paths: string[] }[] = [];
  for (const [key, paths] of byKey) {
    if (paths.length > 1) {
      const atIndex = key.lastIndexOf("@");
      divergent.push({
        id: key.slice(0, atIndex),
        version: Number.parseInt(key.slice(atIndex + 1), 10),
        paths: paths.sort(),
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
