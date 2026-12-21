import type { DatabaseSync } from "node:sqlite";
import {
  evaluateShareClassification,
  evaluateShareScopeKey,
  type ShareAttribution,
  type SharedRecord,
  type ShareScopePolicy,
} from "./records.js";
import {
  type ApplyResult,
  applySyncBatch,
  createSyncState,
  type ResolveConflictOptions,
  recordIdentity,
  type SyncEnvelope,
  type SyncRecord,
  type SyncState,
} from "./sync.js";

/** How long acknowledged outbox rows are kept for idempotent re-staging. */
export const SENT_OUTBOX_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

export interface CacheApplyResult extends ApplyResult {
  /** Records refused by the share scope policy (SHR-003). */
  refused: { key: string; reason: string }[];
}

export interface StageResult {
  queued: boolean;
  reason?: "already-queued" | "already-sent" | "scope-refused" | "classification-refused";
}

/** Classification carried by the common payload; malformed payloads stay undefined. */
function sharedClassification(record: SyncRecord): string | undefined {
  const payload = record.payload;
  if (payload !== null && typeof payload === "object" && !Array.isArray(payload)) {
    const value = (payload as Record<string, unknown>).classification;
    if (typeof value === "string") return value;
  }
  return undefined;
}

/**
 * The classification gate covers content records (knowledge, skills).
 * Approval and revocation records carry no classification and must keep
 * flowing: revocation outranks cached knowledge (SEC-INV-010).
 */
function classificationRefusal(
  record: SyncRecord,
  attribution: ShareAttribution,
): string | undefined {
  if (record.kind !== "knowledge" && record.kind !== "skill") return undefined;
  const result = evaluateShareClassification(sharedClassification(record), attribution);
  return result.ok ? undefined : result.reason;
}

function envelope(records: readonly SyncRecord[], at: string): SyncEnvelope {
  return {
    schemaVersion: 1,
    batchId: `cache_${records.length}`,
    destination: "local",
    sentAt: at,
    records: [...records],
  };
}

/**
 * Durable local mirror of shared knowledge (SQLite). The Git records are the
 * canonical copy; this cache survives process restarts, keeps both sides of
 * unresolved conflicts for review and persists the offline outbox.
 *
 * The scope policy and the data-classification gate are applied on every write:
 * personal scopes require explicit consent, session scopes are never shared
 * (SHR-003) and D2 needs a human-approval attribution. Reads still need
 * validity filtering by the caller (`searchable` does it for search).
 */
export class SharedKnowledgeCache {
  constructor(
    private readonly db: DatabaseSync,
    private readonly now: () => string = () => new Date().toISOString(),
    private readonly policy: ShareScopePolicy = {},
  ) {}

  private loadState(): SyncState {
    const state = createSyncState();
    for (const row of this.db.prepare("SELECT id, record FROM shared_records").all() as {
      id: string;
      record: string;
    }[]) {
      state.records.set(row.id, JSON.parse(row.record) as SyncRecord);
    }
    for (const row of this.db.prepare("SELECT identity, record FROM shared_held").all() as {
      identity: string;
      record: string;
    }[]) {
      state.held.set(row.identity, JSON.parse(row.record) as SyncRecord);
    }
    return state;
  }

  /**
   * Replaces the mirror with the post-application state. The caller holds the
   * write transaction, so this never runs against a stale snapshot.
   */
  private saveState(
    state: SyncState,
    attributed: readonly SharedRecord[],
    conflicts: ApplyResult["conflicts"],
  ): void {
    const at = this.now();
    const incoming = new Map(
      attributed.map((entry) => [
        `${entry.record.id}:${entry.record.contentHash}`,
        entry.attribution,
      ]),
    );
    const knownRecords = new Map(
      (
        this.db.prepare("SELECT id, record, attribution FROM shared_records").all() as {
          id: string;
          record: string;
          attribution: string;
        }[]
      ).map((row) => [
        row.id,
        {
          contentHash: (JSON.parse(row.record) as SyncRecord).contentHash,
          attribution: JSON.parse(row.attribution) as ShareAttribution,
        },
      ]),
    );
    const knownHeld = new Map(
      (
        this.db.prepare("SELECT identity, attribution, reason FROM shared_held").all() as {
          identity: string;
          attribution: string;
          reason: string;
        }[]
      ).map((row) => [
        row.identity,
        { attribution: JSON.parse(row.attribution) as ShareAttribution, reason: row.reason },
      ]),
    );
    const conflictReason = new Map(
      conflicts.filter((entry) => entry.held).map((entry) => [entry.key, entry.reason]),
    );

    this.db.exec("DELETE FROM shared_records; DELETE FROM shared_held");
    const insertRecord = this.db.prepare(
      "INSERT INTO shared_records (id, record, attribution, synced_at) VALUES (?, ?, ?, ?)",
    );
    for (const [id, record] of state.records) {
      const known = knownRecords.get(id);
      // Same content: the original producer keeps the attribution, whoever
      // re-sent it. New content: the producer of that version is recorded.
      const attribution =
        known && known.contentHash === record.contentHash
          ? known.attribution
          : (incoming.get(`${id}:${record.contentHash}`) ??
            known?.attribution ?? { client: "unknown", at });
      insertRecord.run(id, JSON.stringify(record), JSON.stringify(attribution), at);
    }
    const insertHeld = this.db.prepare(
      "INSERT INTO shared_held (identity, record, attribution, reason, held_at) VALUES (?, ?, ?, ?, ?)",
    );
    for (const [identity, record] of state.held) {
      const known = knownHeld.get(identity);
      const attribution = incoming.get(`${record.id}:${record.contentHash}`) ??
        known?.attribution ??
        knownRecords.get(record.id)?.attribution ?? { client: "unknown", at };
      insertHeld.run(
        identity,
        JSON.stringify(record),
        JSON.stringify(attribution),
        conflictReason.get(record.id) ?? known?.reason ?? "held",
        at,
      );
    }
  }

  /**
   * Applies received records idempotently through the canonical resolver
   * (SHR-004). Load, apply and save share one immediate transaction, so a
   * concurrent writer in another process cannot be overwritten.
   */
  receive(
    records: readonly SharedRecord[],
    options: ResolveConflictOptions = {},
  ): CacheApplyResult {
    const refused: CacheApplyResult["refused"] = [];
    const accepted: SharedRecord[] = [];
    for (const shared of records) {
      const scope = evaluateShareScopeKey(shared.record.scopeKey, this.policy);
      if (!scope.ok) {
        refused.push({ key: shared.record.id, reason: `scope-refused: ${scope.reason}` });
        continue;
      }
      const refusal = classificationRefusal(shared.record, shared.attribution);
      if (refusal !== undefined) {
        refused.push({
          key: shared.record.id,
          reason: `classification-refused: ${refusal}`,
        });
        continue;
      }
      accepted.push(shared);
    }

    this.db.exec("BEGIN IMMEDIATE");
    try {
      const state = this.loadState();
      const result = applySyncBatch(
        state,
        envelope(
          accepted.map((shared) => shared.record),
          this.now(),
        ),
        options,
      );
      this.saveState(state, accepted, result.conflicts);
      this.db.exec("COMMIT");
      return { ...result, refused };
    } catch (error) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // preserve the original error
      }
      throw error;
    }
  }

  /** Offline change: queued durably, not applied locally yet (SHR-005). */
  stage(shared: SharedRecord): StageResult {
    const scope = evaluateShareScopeKey(shared.record.scopeKey, this.policy);
    if (!scope.ok) return { queued: false, reason: "scope-refused" };
    const refusal = classificationRefusal(shared.record, shared.attribution);
    if (refusal !== undefined) return { queued: false, reason: "classification-refused" };
    const identity = recordIdentity(shared.record);
    const row = this.db
      .prepare("SELECT state FROM shared_outbox WHERE identity = ?")
      .get(identity) as { state: string } | undefined;
    if (row)
      return { queued: false, reason: row.state === "sent" ? "already-sent" : "already-queued" };
    this.db
      .prepare(
        "INSERT INTO shared_outbox (identity, record, attribution, state, queued_at) VALUES (?, ?, ?, 'queued', ?)",
      )
      .run(identity, JSON.stringify(shared.record), JSON.stringify(shared.attribution), this.now());
    return { queued: true };
  }

  pending(): SharedRecord[] {
    return (
      this.db
        .prepare(
          "SELECT record, attribution FROM shared_outbox WHERE state = 'queued' ORDER BY identity",
        )
        .all() as { record: string; attribution: string }[]
    ).map((row) => ({
      schemaVersion: 1,
      record: JSON.parse(row.record) as SyncRecord,
      attribution: JSON.parse(row.attribution) as ShareAttribution,
    }));
  }

  /** Acknowledges sent records; unacknowledged ones stay queued (SHR-005). */
  markSent(records: readonly SharedRecord[]): void {
    const at = this.now();
    const update = this.db.prepare(
      "UPDATE shared_outbox SET state = 'sent', sent_at = ? WHERE identity = ? AND state = 'queued'",
    );
    for (const shared of records) update.run(at, recordIdentity(shared.record));
    // Acknowledged rows are only kept for idempotent re-staging.
    const cutoff = new Date(Date.parse(at) - SENT_OUTBOX_RETENTION_MS).toISOString();
    this.db.prepare("DELETE FROM shared_outbox WHERE state = 'sent' AND sent_at < ?").run(cutoff);
  }

  /** Drops records the receiver refused; they are reported, not retried forever. */
  discard(records: readonly SharedRecord[]): void {
    const remove = this.db.prepare("DELETE FROM shared_outbox WHERE identity = ?");
    for (const shared of records) remove.run(recordIdentity(shared.record));
  }

  records(): SyncRecord[] {
    return (
      this.db.prepare("SELECT record FROM shared_records ORDER BY id").all() as {
        record: string;
      }[]
    ).map((row) => JSON.parse(row.record) as SyncRecord);
  }

  /** Conflicts that could not be resolved; both sides stay here for review. */
  held(): { record: SyncRecord; reason: string; attribution: ShareAttribution }[] {
    return (
      this.db
        .prepare("SELECT record, reason, attribution FROM shared_held ORDER BY identity")
        .all() as { record: string; reason: string; attribution: string }[]
    ).map((row) => ({
      record: JSON.parse(row.record) as SyncRecord,
      reason: row.reason,
      attribution: JSON.parse(row.attribution) as ShareAttribution,
    }));
  }

  attribution(id: string): ShareAttribution | undefined {
    const row = this.db.prepare("SELECT attribution FROM shared_records WHERE id = ?").get(id) as
      | { attribution: string }
      | undefined;
    return row ? (JSON.parse(row.attribution) as ShareAttribution) : undefined;
  }

  /** Scope permission only (SHR-003); validity is checked by `searchable`. */
  visible(allowedScopeKeys: readonly string[]): SyncRecord[] {
    return this.records().filter((record) => allowedScopeKeys.includes(record.scopeKey));
  }

  /**
   * Records a search may use: readable scope, active status and not expired.
   * Revoked or superseded knowledge is never returned.
   */
  searchable(allowedScopeKeys: readonly string[], now = this.now()): SyncRecord[] {
    const nowMs = Date.parse(now);
    return this.visible(allowedScopeKeys).filter((record) => {
      if (record.status !== "active") return false;
      const expiresAt = (record.payload as { expiresAt?: unknown } | null)?.expiresAt;
      return !(typeof expiresAt === "string" && Date.parse(expiresAt) <= nowMs);
    });
  }
}
