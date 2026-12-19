import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { scopeKeyOf } from "../shared/config.js";
import { canonicalJson, sha256 } from "../shared/hash.js";
import type { KnowledgeRecord } from "../shared/schemas.js";
import { scrubSecrets } from "../shared/scrub.js";

export const SYNC_RECORD_KINDS = [
  "knowledge",
  "skill",
  "policy",
  "approval",
  "revocation",
] as const;
export type SyncRecordKind = (typeof SYNC_RECORD_KINDS)[number];

/** One transferable record. Payloads are already canonical and client-independent. */
export interface SyncRecord {
  kind: SyncRecordKind;
  id: string;
  version: number;
  contentHash: string;
  scopeKey: string;
  status: string;
  trust: "T0" | "T1" | "T2" | "T3";
  updatedAt: string;
  approvalEpoch?: number;
  /** An explicit user override outranks chronology (SHR-013). */
  explicitOverride?: boolean;
  payload: unknown;
}

export interface SyncEnvelope {
  schemaVersion: 1;
  batchId: string;
  /** Origin only; credentials are never part of an envelope. */
  destination: string;
  sentAt: string;
  records: SyncRecord[];
}

/** Record ids are globally unique (prefixed); one live version per subject. */
export function recordKey(record: SyncRecord): string {
  return record.id;
}

/** Exact version identity: two clients may update one subject offline. */
export function recordIdentity(record: SyncRecord): string {
  return `${recordKey(record)}:${record.version}:${record.contentHash}`;
}

const HASH = /^[a-f0-9]{64}$/;
const DATABASE_FILE = /\.(?:db|sqlite|sqlite3)(?:-(?:wal|shm))?$/i;
const SQLITE_MAGIC = "SQLite format 3";
const PRIVATE_KEY = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/;

/** SQLite databases and WAL/SHM files are never synchronized (SHR-012). */
export function databasePayloadReason(payload: unknown): string | undefined {
  if (typeof payload === "string") {
    if (payload.startsWith(SQLITE_MAGIC)) return "payload is a SQLite database";
    if (DATABASE_FILE.test(payload)) return `payload references a database file: ${payload}`;
  }
  if (
    payload instanceof Uint8Array &&
    Buffer.from(payload).toString("latin1").startsWith(SQLITE_MAGIC)
  ) {
    return "payload is a SQLite database";
  }
  if (payload !== null && typeof payload === "object") {
    for (const field of ["path", "file", "database", "filename"] as const) {
      const value = (payload as Record<string, unknown>)[field];
      if (typeof value === "string" && DATABASE_FILE.test(value)) {
        return `payload references a database file: ${value}`;
      }
    }
  }
  return undefined;
}

/** Credential material must be removed before sharing (SHR-011, SHR-006). */
export function credentialPayloadReason(payload: unknown): string | undefined {
  const text = typeof payload === "string" ? payload : (JSON.stringify(payload) ?? "");
  if (PRIVATE_KEY.test(text)) return "payload contains a private key";
  if (scrubSecrets(text) !== text) return "payload contains credential material";
  return undefined;
}

/** Returns the rejection reason, or undefined when the record may be synced. */
export function validateSyncRecord(record: SyncRecord): string | undefined {
  if (!SYNC_RECORD_KINDS.includes(record.kind)) return `unsupported record kind: ${record.kind}`;
  if (record.id.trim().length === 0) return "record id is required";
  if (!Number.isInteger(record.version) || record.version < 1)
    return "record version must be positive";
  if (!HASH.test(record.contentHash)) return "content hash must be sha256";
  if (record.scopeKey.trim().length === 0) return "record scope is required";
  if (Number.isNaN(Date.parse(record.updatedAt))) return "record timestamp is invalid";
  return (
    databasePayloadReason(record.payload) ?? credentialPayloadReason(record.payload) ?? undefined
  );
}

export const SYNC_LOOPBACK_HOSTS = ["127.0.0.1", "::1", "localhost"] as const;
export const SYNC_TOKEN_ENV = "SCHNEE_SYNC_TOKEN";
export const SYNC_AT_REST_KEY_ENV = "SCHNEE_SYNC_AT_REST_KEY";

/** TLS is mandatory except for loopback; userinfo (credentials) is refused (SHR-011). */
export function assertSyncEndpoint(endpoint: string): URL {
  const url = new URL(endpoint);
  if (url.username || url.password) {
    throw new Error("sync endpoint must not embed credentials");
  }
  if (url.protocol === "http:") {
    if (!(SYNC_LOOPBACK_HOSTS as readonly string[]).includes(url.hostname)) {
      throw new Error(`sync endpoint must use TLS: ${url.origin}`);
    }
    return url;
  }
  if (url.protocol !== "https:") {
    throw new Error(`unsupported sync endpoint protocol: ${url.protocol}`);
  }
  return url;
}

/** The transport reads the token from the environment; it is never stored. */
export function readSyncToken(env: Record<string, string | undefined>): string | undefined {
  const token = env[SYNC_TOKEN_ENV];
  return token && token.trim().length > 0 ? token : undefined;
}

export interface SyncPrincipal {
  id: string;
  teamIds: string[];
}

export interface SyncPolicy {
  /** Sync is opt-in (SHR-010). */
  enabled: boolean;
  /** Explicitly allowed scopes. */
  scopeKeys: string[];
  allowedTeams?: string[];
  allowedPrincipals?: string[];
}

export type SyncAuthorization =
  { ok: true } | { ok: false; reason: "disabled" | "scope-not-allowed" | "principal-not-allowed" };

/** Enforces member/team authorization for one scope (SHR-010). */
export function authorizeSync(
  principal: SyncPrincipal,
  scopeKey: string,
  policy: SyncPolicy,
): SyncAuthorization {
  if (!policy.enabled) return { ok: false, reason: "disabled" };
  if (!policy.scopeKeys.includes(scopeKey)) return { ok: false, reason: "scope-not-allowed" };
  const principalAllowed = policy.allowedPrincipals?.includes(principal.id) ?? false;
  const teamAllowed = principal.teamIds.some((team) => policy.allowedTeams?.includes(team));
  if (!principalAllowed && !teamAllowed) return { ok: false, reason: "principal-not-allowed" };
  return { ok: true };
}

export type ConflictOutcome =
  | { outcome: "identical"; record: SyncRecord; reason: string }
  | { outcome: "winner"; winner: SyncRecord; rejected: SyncRecord; reason: string }
  | { outcome: "held"; records: [SyncRecord, SyncRecord]; reason: string };

/** T0 is the most trusted level. */
const TRUST_RANK: Record<SyncRecord["trust"], number> = { T0: 3, T1: 2, T2: 1, T3: 0 };

function isRevocation(record: SyncRecord): boolean {
  return record.kind === "revocation" || record.status === "revoked";
}

function winnerOf(a: SyncRecord, b: SyncRecord, reason: string): ConflictOutcome {
  return { outcome: "winner", winner: a, rejected: b, reason };
}

export interface ResolveConflictOptions {
  /** Policy hook: returns the record in the narrower scope, if policy allows it. */
  narrowerScope?: (a: SyncRecord, b: SyncRecord) => SyncRecord | undefined;
}

/**
 * Canonical resolver (SHR-013): revocation first > explicit override > same
 * scope/permission chronology (version as tiebreaker) > narrower scope when
 * policy allows > authority/trust > hold both for a human.
 */
export function resolveSyncConflict(
  local: SyncRecord,
  remote: SyncRecord,
  options: ResolveConflictOptions = {},
): ConflictOutcome {
  if (local.id !== remote.id) {
    return { outcome: "held", records: [local, remote], reason: "different records" };
  }
  if (local.contentHash === remote.contentHash) {
    return { outcome: "identical", record: local, reason: "same content hash" };
  }

  if (isRevocation(local) !== isRevocation(remote)) {
    return isRevocation(local)
      ? winnerOf(local, remote, "revocation takes precedence")
      : winnerOf(remote, local, "revocation takes precedence");
  }

  if ((local.explicitOverride ?? false) !== (remote.explicitOverride ?? false)) {
    return local.explicitOverride
      ? winnerOf(local, remote, "explicit override")
      : winnerOf(remote, local, "explicit override");
  }

  if (local.scopeKey === remote.scopeKey) {
    const time = Date.parse(local.updatedAt) - Date.parse(remote.updatedAt);
    if (time !== 0) {
      return time > 0
        ? winnerOf(local, remote, "later update in the same scope")
        : winnerOf(remote, local, "later update in the same scope");
    }
    if (local.version !== remote.version) {
      return local.version > remote.version
        ? winnerOf(local, remote, "version tiebreaker")
        : winnerOf(remote, local, "version tiebreaker");
    }
    const trust = TRUST_RANK[local.trust] - TRUST_RANK[remote.trust];
    if (trust !== 0) {
      return trust > 0
        ? winnerOf(local, remote, "higher trust")
        : winnerOf(remote, local, "higher trust");
    }
    return { outcome: "held", records: [local, remote], reason: "unresolved same-scope conflict" };
  }

  const narrower = options.narrowerScope?.(local, remote);
  if (narrower) {
    const other = narrower === local ? remote : local;
    return winnerOf(narrower, other, "narrower scope allowed by policy");
  }

  const trust = TRUST_RANK[local.trust] - TRUST_RANK[remote.trust];
  if (trust !== 0) {
    return trust > 0
      ? winnerOf(local, remote, "higher trust")
      : winnerOf(remote, local, "higher trust");
  }
  return { outcome: "held", records: [local, remote], reason: "unresolved cross-scope conflict" };
}

/** Offline changes stay queued until a successful resend (SHR-014). */
export class OfflineSyncQueue {
  private readonly queued = new Map<string, SyncRecord>();
  private readonly sent = new Set<string>();

  enqueue(record: SyncRecord): { queued: boolean; reason?: "already-sent" | "already-queued" } {
    const identity = recordIdentity(record);
    if (this.sent.has(identity)) return { queued: false, reason: "already-sent" };
    if (this.queued.has(identity)) return { queued: false, reason: "already-queued" };
    this.queued.set(identity, record);
    return { queued: true };
  }

  pending(): SyncRecord[] {
    return [...this.queued.entries()]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([, record]) => record);
  }

  /** Idempotent: marking a batch twice changes nothing. */
  markSent(batch: SyncEnvelope): void {
    for (const record of batch.records) {
      const identity = recordIdentity(record);
      this.sent.add(identity);
      this.queued.delete(identity);
    }
  }

  /** Drops records the receiver refused; they are reported, not retried forever. */
  discard(records: readonly SyncRecord[]): void {
    for (const record of records) this.queued.delete(recordIdentity(record));
  }

  isSent(record: SyncRecord): boolean {
    return this.sent.has(recordIdentity(record));
  }

  size(): number {
    return this.queued.size;
  }
}

export interface SyncState {
  records: Map<string, SyncRecord>;
  /** Unresolved conflicts keep both sides for human review. */
  held: Map<string, SyncRecord>;
}

export function createSyncState(): SyncState {
  return { records: new Map(), held: new Map() };
}

export interface ApplyResult {
  applied: SyncRecord[];
  duplicates: string[];
  conflicts: { key: string; reason: string; held: boolean }[];
  /** Resolved conflicts: the losing side stays available, never silently dropped. */
  resolved: { key: string; winner: SyncRecord; rejected: SyncRecord; reason: string }[];
}

function heldIdentity(record: SyncRecord): string {
  return recordIdentity(record);
}

/** Applies a batch idempotently and never silently loses a conflicting record. */
export function applySyncBatch(
  state: SyncState,
  batch: SyncEnvelope,
  options: ResolveConflictOptions = {},
): ApplyResult {
  const result: ApplyResult = { applied: [], duplicates: [], conflicts: [], resolved: [] };
  for (const incoming of batch.records) {
    const reason = validateSyncRecord(incoming);
    if (reason) {
      // An invalid record is kept for human review, not just reported.
      state.held.set(heldIdentity(incoming), incoming);
      result.conflicts.push({ key: recordKey(incoming), reason: `invalid: ${reason}`, held: true });
      continue;
    }
    const key = recordKey(incoming);
    const existing = state.records.get(key);
    if (!existing) {
      state.records.set(key, incoming);
      result.applied.push(incoming);
      continue;
    }
    const outcome = resolveSyncConflict(existing, incoming, options);
    if (outcome.outcome === "identical") {
      result.duplicates.push(key);
    } else if (outcome.outcome === "winner") {
      state.records.set(key, outcome.winner);
      // The key is settled: older held pairs for it are stale.
      for (const [identity, record] of state.held) {
        if (record.id === key) state.held.delete(identity);
      }
      result.resolved.push({
        key,
        winner: outcome.winner,
        rejected: outcome.rejected,
        reason: outcome.reason,
      });
      if (outcome.winner.contentHash === incoming.contentHash) result.applied.push(incoming);
      else result.duplicates.push(key);
      result.conflicts.push({ key, reason: outcome.reason, held: false });
    } else {
      let newlyHeld = false;
      for (const record of outcome.records) {
        const identity = heldIdentity(record);
        if (!state.held.has(identity)) {
          state.held.set(identity, record);
          newlyHeld = true;
        }
      }
      result.conflicts.push({
        key,
        reason: newlyHeld ? outcome.reason : `${outcome.reason} (already held)`,
        held: true,
      });
    }
  }
  return result;
}

export interface SyncAuditEntry {
  at: string;
  actor: string;
  action: "sync-sent" | "sync-applied" | "sync-rejected" | "sync-conflict-held";
  /** Origin only; tokens and credentials are never recorded. */
  destination: string;
  recordCount: number;
  detail?: string;
}

export class SyncAuditLog {
  private readonly items: SyncAuditEntry[] = [];

  record(entry: SyncAuditEntry): void {
    this.items.push({ ...entry });
  }

  entries(): readonly SyncAuditEntry[] {
    return this.items;
  }
}

/** The transport owns authentication (existing client mechanism or env token). */
export interface SyncTransport {
  send(
    endpoint: string,
    envelope: SyncEnvelope,
  ): Promise<{ accepted: string[]; rejected: { key: string; reason: string }[] }>;
}

export interface CreateSyncClientOptions {
  endpoint: string;
  principal: SyncPrincipal;
  policy: SyncPolicy;
  transport: SyncTransport;
  now: () => string;
  audit?: SyncAuditLog;
}

export interface EnqueueResult {
  queued: string[];
  rejected: { key: string; reason: string }[];
}

export interface FlushResult {
  ok: boolean;
  accepted: string[];
  rejected: { key: string; reason: string }[];
  error?: string;
}

export interface SyncClient {
  readonly endpoint: string;
  enqueue(records: readonly SyncRecord[]): EnqueueResult;
  pending(): SyncRecord[];
  flush(): Promise<FlushResult>;
  audit(): readonly SyncAuditEntry[];
}

/**
 * Record-level sync client (SHR-010..014): opt-in, authorized per scope,
 * TLS-checked, queued while offline and idempotent on resend. It never sees
 * the auth token, which the transport resolves.
 */
export function createSyncClient(options: CreateSyncClientOptions): SyncClient {
  const endpoint = assertSyncEndpoint(options.endpoint).origin;
  const queue = new OfflineSyncQueue();
  const audit = options.audit ?? new SyncAuditLog();

  return {
    endpoint,
    enqueue(records) {
      const result: EnqueueResult = { queued: [], rejected: [] };
      for (const record of records) {
        const key = recordKey(record);
        const invalid = validateSyncRecord(record);
        if (invalid) {
          result.rejected.push({ key, reason: invalid });
          continue;
        }
        const authorization = authorizeSync(options.principal, record.scopeKey, options.policy);
        if (!authorization.ok) {
          const reason = `not authorized: ${authorization.reason}`;
          result.rejected.push({ key, reason });
          audit.record({
            at: options.now(),
            actor: options.principal.id,
            action: "sync-rejected",
            destination: endpoint,
            recordCount: 1,
            detail: reason,
          });
          continue;
        }
        const queued = queue.enqueue(record);
        if (queued.queued) result.queued.push(key);
        else result.rejected.push({ key, reason: queued.reason ?? "not queued" });
      }
      return result;
    },
    pending: () => queue.pending(),
    async flush() {
      const records = queue.pending();
      if (records.length === 0) return { ok: true, accepted: [], rejected: [] };
      const batchId = `batch_${sha256(
        canonicalJson({ destination: endpoint, records: records.map(recordIdentity).sort() }),
      ).slice(0, 32)}`;
      const envelope: SyncEnvelope = {
        schemaVersion: 1,
        batchId,
        destination: endpoint,
        sentAt: options.now(),
        records,
      };
      try {
        const outcome = await options.transport.send(endpoint, envelope);
        const rejectedRecords = records.filter((record) =>
          outcome.rejected.some((rejection) => rejection.key === recordIdentity(record)),
        );
        queue.markSent(envelope);
        queue.discard(rejectedRecords);
        audit.record({
          at: options.now(),
          actor: options.principal.id,
          action: "sync-sent",
          destination: endpoint,
          recordCount: records.length,
          detail: `${outcome.accepted.length} accepted, ${outcome.rejected.length} rejected`,
        });
        for (const rejection of outcome.rejected) {
          audit.record({
            at: options.now(),
            actor: options.principal.id,
            action: "sync-rejected",
            destination: endpoint,
            recordCount: 1,
            detail: `${rejection.key}: ${rejection.reason}`,
          });
        }
        return {
          ok: outcome.rejected.length === 0,
          accepted: outcome.accepted,
          rejected: outcome.rejected,
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        audit.record({
          at: options.now(),
          actor: options.principal.id,
          action: "sync-rejected",
          destination: endpoint,
          recordCount: records.length,
          detail: `transport error: ${message}`,
        });
        return { ok: false, accepted: [], rejected: [], error: message };
      }
    },
    audit: () => audit.entries(),
  };
}

export interface SealedData {
  algorithm: "aes-256-gcm";
  iv: string;
  tag: string;
  data: string;
}

/** Optional encryption at rest (SHR-011) using a key from the environment. */
export function readAtRestKey(env: Record<string, string | undefined>): Buffer | undefined {
  const raw = env[SYNC_AT_REST_KEY_ENV];
  if (!raw) return undefined;
  const key = Buffer.from(raw, "base64");
  if (key.length !== 32) throw new Error(`${SYNC_AT_REST_KEY_ENV} must be 32 bytes in base64`);
  return key;
}

export function sealAtRest(plaintext: string, key: Buffer): SealedData {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const data = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return {
    algorithm: "aes-256-gcm",
    iv: iv.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
    data: data.toString("base64"),
  };
}

export function openAtRest(sealed: SealedData, key: Buffer): string {
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(sealed.iv, "base64"));
  decipher.setAuthTag(Buffer.from(sealed.tag, "base64"));
  return Buffer.concat([
    decipher.update(Buffer.from(sealed.data, "base64")),
    decipher.final(),
  ]).toString("utf8");
}

/** Maps a Git-backed knowledge record into the transfer format. */
export function syncRecordFromKnowledge(
  record: KnowledgeRecord,
  overrides: Partial<Pick<SyncRecord, "trust" | "explicitOverride">> = {},
): SyncRecord {
  return {
    kind: "knowledge",
    id: record.id,
    version: record.version,
    contentHash: record.contentHash,
    scopeKey: scopeKeyOf(record.scope),
    status: record.status,
    trust: overrides.trust ?? "T1",
    updatedAt: record.updatedAt,
    approvalEpoch: record.approvalEpoch,
    ...(overrides.explicitOverride !== undefined
      ? { explicitOverride: overrides.explicitOverride }
      : {}),
    payload: record,
  };
}
