import type { DatabaseSync } from "node:sqlite";
import type { ShareAttribution, SharedRecord } from "./records.js";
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
 */
export class SharedKnowledgeCache {
  constructor(
    private readonly db: DatabaseSync,
    private readonly now: () => string = () => new Date().toISOString(),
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

  /** Replaces the mirror with the post-application state in one savepoint. */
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
    const knownAttribution = new Map(
      (
        this.db.prepare("SELECT id, attribution FROM shared_records").all() as {
          id: string;
          attribution: string;
        }[]
      ).map((row) => [row.id, JSON.parse(row.attribution) as ShareAttribution]),
    );
    const knownHeldReason = new Map(
      (
        this.db.prepare("SELECT identity, reason FROM shared_held").all() as {
          identity: string;
          reason: string;
        }[]
      ).map((row) => [row.identity, row.reason]),
    );
    const conflictReason = new Map(
      conflicts.filter((entry) => entry.held).map((entry) => [entry.key, entry.reason]),
    );

    this.db.exec("SAVEPOINT shared_cache");
    try {
      this.db.exec("DELETE FROM shared_records; DELETE FROM shared_held");
      const insertRecord = this.db.prepare(
        "INSERT INTO shared_records (id, record, attribution, synced_at) VALUES (?, ?, ?, ?)",
      );
      for (const [id, record] of state.records) {
        const attribution = incoming.get(`${id}:${record.contentHash}`) ??
          knownAttribution.get(id) ?? { client: "unknown", at };
        insertRecord.run(id, JSON.stringify(record), JSON.stringify(attribution), at);
      }
      const insertHeld = this.db.prepare(
        "INSERT INTO shared_held (identity, record, reason, held_at) VALUES (?, ?, ?, ?)",
      );
      for (const [identity, record] of state.held) {
        insertHeld.run(
          identity,
          JSON.stringify(record),
          conflictReason.get(record.id) ?? knownHeldReason.get(identity) ?? "held",
          at,
        );
      }
      this.db.exec("RELEASE shared_cache");
    } catch (error) {
      try {
        this.db.exec("ROLLBACK TO shared_cache; RELEASE shared_cache");
      } catch {
        // preserve the original error
      }
      throw error;
    }
  }

  /** Applies received records idempotently through the canonical resolver (SHR-004). */
  receive(records: readonly SharedRecord[], options: ResolveConflictOptions = {}): ApplyResult {
    const state = this.loadState();
    const result = applySyncBatch(
      state,
      envelope(
        records.map((shared) => shared.record),
        this.now(),
      ),
      options,
    );
    this.saveState(state, records, result.conflicts);
    return result;
  }

  /** Offline change: queued durably, not applied locally yet (SHR-005). */
  stage(shared: SharedRecord): { queued: boolean; reason?: "already-queued" } {
    const identity = recordIdentity(shared.record);
    const exists = this.db
      .prepare("SELECT 1 AS present FROM shared_outbox WHERE identity = ?")
      .get(identity);
    if (exists) return { queued: false, reason: "already-queued" };
    this.db
      .prepare(
        "INSERT INTO shared_outbox (identity, record, attribution, queued_at) VALUES (?, ?, ?, ?)",
      )
      .run(identity, JSON.stringify(shared.record), JSON.stringify(shared.attribution), this.now());
    return { queued: true };
  }

  pending(): SharedRecord[] {
    return (
      this.db.prepare("SELECT record, attribution FROM shared_outbox ORDER BY identity").all() as {
        record: string;
        attribution: string;
      }[]
    ).map((row) => ({
      schemaVersion: 1,
      record: JSON.parse(row.record) as SyncRecord,
      attribution: JSON.parse(row.attribution) as ShareAttribution,
    }));
  }

  /** Empties acknowledged records; unacknowledged ones stay queued (SHR-005). */
  markSent(records: readonly SharedRecord[]): void {
    const remove = this.db.prepare("DELETE FROM shared_outbox WHERE identity = ?");
    this.db.exec("SAVEPOINT shared_outbox");
    try {
      for (const shared of records) remove.run(recordIdentity(shared.record));
      this.db.exec("RELEASE shared_outbox");
    } catch (error) {
      try {
        this.db.exec("ROLLBACK TO shared_outbox; RELEASE shared_outbox");
      } catch {
        // preserve the original error
      }
      throw error;
    }
  }

  /** Drops records the receiver refused; they are reported, not retried forever. */
  discard(records: readonly SharedRecord[]): void {
    this.markSent(records);
  }

  records(): SyncRecord[] {
    return (
      this.db.prepare("SELECT record FROM shared_records ORDER BY id").all() as {
        record: string;
      }[]
    ).map((row) => JSON.parse(row.record) as SyncRecord);
  }

  /** Conflicts that could not be resolved; both sides stay here for review. */
  held(): { record: SyncRecord; reason: string }[] {
    return (
      this.db.prepare("SELECT record, reason FROM shared_held ORDER BY identity").all() as {
        record: string;
        reason: string;
      }[]
    ).map((row) => ({ record: JSON.parse(row.record) as SyncRecord, reason: row.reason }));
  }

  attribution(id: string): ShareAttribution | undefined {
    const row = this.db.prepare("SELECT attribution FROM shared_records WHERE id = ?").get(id) as
      | { attribution: string }
      | undefined;
    return row ? (JSON.parse(row.attribution) as ShareAttribution) : undefined;
  }

  /** Search-time permission enforcement: only readable scopes are returned (SHR-003). */
  visible(allowedScopeKeys: readonly string[]): SyncRecord[] {
    return this.records().filter((record) => allowedScopeKeys.includes(record.scopeKey));
  }
}
