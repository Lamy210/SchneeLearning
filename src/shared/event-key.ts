import { sha256 } from "./hash.js";

export interface EventKeyInput {
  client: string;
  clientInstanceId?: string;
  sessionId?: string;
  type: string;
  externalId?: string;
  occurredAt: string;
  contentHash: string;
}

/**
 * Canonical event identity (docs/specifications/data-contracts.md §5):
 * sha256(client \\0 clientInstanceId \\0 sessionId \\0 type \\0 (externalId ?? occurredAt:contentHash)).
 */
export function canonicalEventKey(input: EventKeyInput): string {
  const external = input.externalId ?? `${input.occurredAt}:${input.contentHash}`;
  return sha256(
    [
      input.client,
      input.clientInstanceId ?? "unknown",
      input.sessionId ?? "",
      input.type,
      external,
    ].join("\0"),
  );
}
