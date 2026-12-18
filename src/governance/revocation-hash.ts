import { canonicalJson, sha256 } from "../shared/hash.js";
import type { RevocationRecord } from "../shared/schemas.js";

const PREFIX = "schnee/revocation/v1\0";

export function revocationRecordHash(
  record: Omit<RevocationRecord, "hash"> & Partial<Pick<RevocationRecord, "hash" | "signature">>,
): string {
  const { hash: _hash, signature: _signature, ...body } = record;
  return sha256(`${PREFIX}${canonicalJson(body)}`);
}
