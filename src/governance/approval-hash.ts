import { canonicalJson, sha256 } from "../shared/hash.js";
import type { ApprovalRecord } from "../shared/schemas.js";

const PREFIX = "schnee/approval/v1\0";

/** Chain hash per DATA-AC-06 (`hash` and `signature` excluded). */
export function approvalRecordHash(
  record: Omit<ApprovalRecord, "hash"> & Partial<Pick<ApprovalRecord, "hash" | "signature">>,
): string {
  const { hash: _hash, signature: _signature, ...body } = record;
  return sha256(`${PREFIX}${canonicalJson(body)}`);
}

export function assertApprovalHash(record: ApprovalRecord): void {
  const expected = approvalRecordHash(record);
  if (record.hash !== expected) {
    throw new Error(`approval hash mismatch for ${record.id}`);
  }
}
