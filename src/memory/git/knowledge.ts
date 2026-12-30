import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { subjectGovernanceState } from "../../governance/chain.js";
import { evaluateGovernanceTrust } from "../../governance/watermark.js";
import { scopeKeyOf } from "../../shared/config.js";
import { contentHash } from "../../shared/hash.js";
import { type KnowledgeRecord, knowledgeRecordSchema } from "../../shared/schemas.js";
import { resolveSchneePath } from "./paths.js";

export function knowledgeRecordContentHash(
  record: Omit<KnowledgeRecord, "contentHash"> & Partial<Pick<KnowledgeRecord, "contentHash">>,
): string {
  // Approval pointer is attached after manifest binding; artifact hash excludes it.
  const { contentHash: _ignored, approvalRef: _approvalRef, ...body } = record;
  return contentHash(body);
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
  const governed = subjectGovernanceState(cwd, scopeKey, {
    type: "knowledge",
    id: record.id,
    version: record.version,
    contentHash: record.contentHash,
  });
  if (governed === "revoked" || record.status === "revoked") return "revoked";
  if (record.status !== "active") return "quarantined";
  if (governed !== "approved") return "quarantined";
  if (record.approvalRef === undefined) return "quarantined";
  return "active";
}
