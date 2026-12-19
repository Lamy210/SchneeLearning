import { describe, expect, it } from "vitest";
import type { KnowledgeRecord } from "../../src/shared/schemas.js";
import {
  applySyncBatch,
  assertSyncEndpoint,
  authorizeSync,
  createSyncClient,
  createSyncState,
  OfflineSyncQueue,
  openAtRest,
  readAtRestKey,
  readSyncToken,
  recordIdentity,
  recordKey,
  resolveSyncConflict,
  SYNC_TOKEN_ENV,
  SyncAuditLog,
  type SyncEnvelope,
  type SyncRecord,
  type SyncTransport,
  sealAtRest,
  syncRecordFromKnowledge,
  validateSyncRecord,
} from "../../src/sharing/sync.js";

const NOW = "2026-12-19T00:00:00.000Z";
const SCOPE = "org-a__repo-a";

function record(overrides: Partial<SyncRecord> = {}): SyncRecord {
  return {
    kind: "knowledge",
    id: "kn_1",
    version: 1,
    contentHash: "a".repeat(64),
    scopeKey: SCOPE,
    status: "active",
    trust: "T1",
    updatedAt: NOW,
    payload: { statement: "cache keys must be documented" },
    ...overrides,
  };
}

const POLICY = {
  enabled: true,
  scopeKeys: [SCOPE],
  allowedTeams: ["team-a"],
};
const PRINCIPAL = { id: "user-1", teamIds: ["team-a"] };

function transport(
  outcome: { accepted: string[]; rejected: { key: string; reason: string }[] } | Error,
) {
  const batches: SyncEnvelope[] = [];
  const port: SyncTransport = {
    async send(_endpoint, envelope) {
      batches.push(envelope);
      if (outcome instanceof Error) throw outcome;
      return outcome;
    },
  };
  return { port, batches };
}

describe("sync endpoint and token", () => {
  it("requires TLS except on loopback and refuses embedded credentials", () => {
    expect(assertSyncEndpoint("https://sync.example/api").origin).toBe("https://sync.example");
    expect(assertSyncEndpoint("http://127.0.0.1:8787").origin).toBe("http://127.0.0.1:8787");
    expect(assertSyncEndpoint("http://localhost:8787").hostname).toBe("localhost");
    expect(() => assertSyncEndpoint("http://sync.example")).toThrow(/TLS/);
    expect(() => assertSyncEndpoint("https://user:pass@sync.example")).toThrow(/credentials/);
    expect(() => assertSyncEndpoint("ftp://sync.example")).toThrow(/protocol/);
  });

  it("reads the token from the environment without storing it", () => {
    expect(readSyncToken({ [SYNC_TOKEN_ENV]: "secret-token" })).toBe("secret-token");
    expect(readSyncToken({ [SYNC_TOKEN_ENV]: "  " })).toBeUndefined();
    expect(readSyncToken({})).toBeUndefined();
  });
});

describe("sync authorization", () => {
  it("is opt-in and enforces scope plus member/team grants", () => {
    expect(authorizeSync(PRINCIPAL, SCOPE, { ...POLICY, enabled: false })).toEqual({
      ok: false,
      reason: "disabled",
    });
    expect(authorizeSync(PRINCIPAL, "other-scope", POLICY)).toEqual({
      ok: false,
      reason: "scope-not-allowed",
    });
    expect(authorizeSync({ id: "outsider", teamIds: ["team-z"] }, SCOPE, POLICY)).toEqual({
      ok: false,
      reason: "principal-not-allowed",
    });
    expect(
      authorizeSync({ id: "outsider", teamIds: [] }, SCOPE, {
        ...POLICY,
        allowedPrincipals: ["outsider"],
      }),
    ).toEqual({ ok: true });
    expect(authorizeSync(PRINCIPAL, SCOPE, POLICY)).toEqual({ ok: true });
  });
});

describe("sync record validation", () => {
  it("accepts a record-level payload", () => {
    expect(validateSyncRecord(record())).toBeUndefined();
  });

  it("refuses SQLite databases and WAL files", () => {
    expect(validateSyncRecord(record({ payload: "SQLite format 3\u0000rest" }))).toContain(
      "SQLite database",
    );
    expect(validateSyncRecord(record({ payload: { path: ".schnee/local/schnee.db" } }))).toContain(
      "database file",
    );
    expect(validateSyncRecord(record({ payload: ".schnee/local/schnee.db-wal" }))).toContain(
      "database file",
    );
  });

  it("refuses credential material and malformed identities", () => {
    expect(validateSyncRecord(record({ payload: "-----BEGIN RSA PRIVATE KEY-----" }))).toContain(
      "private key",
    );
    expect(validateSyncRecord(record({ payload: { text: "token=supersecret" } }))).toContain(
      "credential",
    );
    expect(validateSyncRecord(record({ kind: "unknown" as SyncRecord["kind"] }))).toContain(
      "unsupported record kind",
    );
    expect(validateSyncRecord(record({ version: 0 }))).toContain("version");
    expect(validateSyncRecord(record({ contentHash: "xyz" }))).toContain("sha256");
    expect(validateSyncRecord(record({ updatedAt: "not-a-date" }))).toContain("timestamp");
  });
});

describe("canonical conflict resolver", () => {
  it("applies revocation before any update", () => {
    const revoked = record({
      kind: "revocation",
      status: "revoked",
      updatedAt: "2026-01-01T00:00:00.000Z",
      contentHash: "b".repeat(64),
    });
    const updated = record({
      updatedAt: "2026-12-01T00:00:00.000Z",
      version: 9,
      contentHash: "c".repeat(64),
    });
    const outcome = resolveSyncConflict(revoked, updated);
    expect(outcome).toEqual(
      expect.objectContaining({ outcome: "winner", reason: "revocation takes precedence" }),
    );
    if (outcome.outcome === "winner") expect(outcome.winner).toBe(revoked);
  });

  it("applies an explicit override next", () => {
    const override = record({
      explicitOverride: true,
      updatedAt: "2026-01-01T00:00:00.000Z",
      contentHash: "b".repeat(64),
    });
    const later = record({ updatedAt: "2026-12-01T00:00:00.000Z", contentHash: "c".repeat(64) });
    const outcome = resolveSyncConflict(override, later);
    if (outcome.outcome !== "winner") throw new Error(outcome.outcome);
    expect(outcome.winner).toBe(override);
  });

  it("uses chronology in the same scope, then version, then trust", () => {
    const older = record({ updatedAt: "2026-12-01T00:00:00.000Z", contentHash: "b".repeat(64) });
    const newer = record({ updatedAt: "2026-12-02T00:00:00.000Z", contentHash: "c".repeat(64) });
    expect(resolveSyncConflict(older, newer)).toEqual(
      expect.objectContaining({ outcome: "winner", winner: newer }),
    );

    const lowVersion = record({ version: 1, contentHash: "c".repeat(64) });
    const highVersion = record({ version: 2, contentHash: "d".repeat(64) });
    expect(resolveSyncConflict(lowVersion, highVersion)).toEqual(
      expect.objectContaining({
        outcome: "winner",
        winner: highVersion,
        reason: "version tiebreaker",
      }),
    );

    const trusted = record({ trust: "T0", contentHash: "e".repeat(64) });
    const untrusted = record({ trust: "T3", contentHash: "f".repeat(64) });
    expect(resolveSyncConflict(untrusted, trusted)).toEqual(
      expect.objectContaining({ outcome: "winner", winner: trusted }),
    );
  });

  it("holds fully tied records for a human", () => {
    const outcome = resolveSyncConflict(record(), record({ contentHash: "b".repeat(64) }));
    expect(outcome).toEqual(
      expect.objectContaining({ outcome: "held", reason: "unresolved same-scope conflict" }),
    );
  });

  it("prefers the narrower scope only when policy allows, otherwise trust or hold", () => {
    const wide = record({ scopeKey: "org-a", contentHash: "b".repeat(64) });
    const narrow = record({ scopeKey: "org-a__repo-a", contentHash: "c".repeat(64) });
    expect(resolveSyncConflict(wide, narrow)).toEqual(expect.objectContaining({ outcome: "held" }));
    expect(
      resolveSyncConflict(wide, narrow, {
        narrowerScope: (a, b) => (b.scopeKey.length > a.scopeKey.length ? b : a),
      }),
    ).toEqual(expect.objectContaining({ outcome: "winner", winner: narrow }));

    const trustedWide = { ...wide, trust: "T0" as const };
    expect(resolveSyncConflict(trustedWide, narrow)).toEqual(
      expect.objectContaining({ outcome: "winner", winner: trustedWide }),
    );
  });

  it("recognizes identical content", () => {
    expect(resolveSyncConflict(record(), record())).toEqual(
      expect.objectContaining({ outcome: "identical" }),
    );
  });
});

describe("offline queue", () => {
  it("dedupes pending records and marks sent batches idempotently", () => {
    const queue = new OfflineSyncQueue();
    const first = record();
    expect(queue.enqueue(first)).toEqual({ queued: true });
    expect(queue.enqueue(first)).toEqual({ queued: false, reason: "already-queued" });
    const newer = record({ version: 2, contentHash: "b".repeat(64) });
    expect(queue.enqueue(newer)).toEqual({ queued: true });
    // Two versions of one subject can be pending at the same time.
    expect(queue.pending().map((item) => item.version)).toEqual([1, 2]);

    const batch: SyncEnvelope = {
      schemaVersion: 1,
      batchId: "batch_1",
      destination: "https://sync.example",
      sentAt: NOW,
      records: [first, newer],
    };
    queue.markSent(batch);
    queue.markSent(batch);
    expect(queue.pending()).toEqual([]);
    expect(queue.isSent(newer)).toBe(true);
    expect(queue.enqueue(newer)).toEqual({ queued: false, reason: "already-sent" });
  });
});

describe("applying sync batches", () => {
  function batch(records: SyncRecord[]): SyncEnvelope {
    return {
      schemaVersion: 1,
      batchId: "batch_1",
      destination: "https://sync.example",
      sentAt: NOW,
      records,
    };
  }

  it("is idempotent", () => {
    const state = createSyncState();
    const envelope = batch([record()]);
    expect(applySyncBatch(state, envelope).applied).toHaveLength(1);
    const again = applySyncBatch(state, envelope);
    expect(again.applied).toHaveLength(0);
    expect(again.duplicates).toEqual([recordKey(record())]);
    expect(state.records.size).toBe(1);
  });

  it("keeps the winner and never loses a held record", () => {
    const state = createSyncState();
    const local = record();
    state.records.set(recordKey(local), local);

    const revocation = record({
      kind: "revocation",
      status: "revoked",
      contentHash: "b".repeat(64),
    });
    const won = applySyncBatch(state, batch([revocation]));
    expect(won.conflicts[0]).toEqual(
      expect.objectContaining({ held: false, reason: "revocation takes precedence" }),
    );
    expect(state.records.get(recordKey(local))?.kind).toBe("revocation");

    const tieA = record({ version: 2, contentHash: "c".repeat(64) });
    const tieB = record({ version: 2, contentHash: "d".repeat(64) });
    state.records.set(recordKey(tieA), tieA);
    const held = applySyncBatch(state, batch([tieB]));
    expect(held.conflicts[0]).toEqual(expect.objectContaining({ held: true }));
    expect(state.held.size).toBe(2);
    const again = applySyncBatch(state, batch([tieB]));
    expect(again.conflicts[0]?.reason).toContain("already held");
    expect(state.held.size).toBe(2);
  });
});

describe("sync client", () => {
  it("rejects unauthorized records and audits the refusal", () => {
    const { port } = transport({ accepted: [], rejected: [] });
    const client = createSyncClient({
      endpoint: "https://sync.example",
      principal: { id: "outsider", teamIds: [] },
      policy: POLICY,
      transport: port,
      now: () => NOW,
    });
    const result = client.enqueue([record()]);
    expect(result.queued).toEqual([]);
    expect(result.rejected[0]?.reason).toBe("not authorized: principal-not-allowed");
    expect(client.audit()).toEqual([
      expect.objectContaining({ action: "sync-rejected", destination: "https://sync.example" }),
    ]);
  });

  it("sends a deterministic envelope, marks it sent and never resends it", async () => {
    const { port, batches } = transport({ accepted: [recordIdentity(record())], rejected: [] });
    const client = createSyncClient({
      endpoint: "https://sync.example",
      principal: PRINCIPAL,
      policy: POLICY,
      transport: port,
      now: () => NOW,
    });
    client.enqueue([record()]);
    const first = await client.flush();
    expect(first).toEqual({ ok: true, accepted: [recordIdentity(record())], rejected: [] });
    expect(batches[0]?.destination).toBe("https://sync.example");
    expect(batches[0]?.batchId).toMatch(/^batch_[a-f0-9]{32}$/);

    const second = await client.flush();
    expect(second).toEqual({ ok: true, accepted: [], rejected: [] });
    expect(batches).toHaveLength(1);
    expect(client.audit().map((entry) => entry.action)).toEqual(["sync-sent"]);
  });

  it("keeps the queue on a transport error and discards refused records", async () => {
    const failing = transport(new Error("connection reset"));
    const offline = createSyncClient({
      endpoint: "https://sync.example",
      principal: PRINCIPAL,
      policy: POLICY,
      transport: failing.port,
      now: () => NOW,
    });
    offline.enqueue([record()]);
    expect(await offline.flush()).toEqual(
      expect.objectContaining({ ok: false, error: "connection reset" }),
    );
    expect(offline.pending()).toHaveLength(1);
    expect(offline.audit()[0]?.detail).toContain("transport error");

    const refusing = transport({
      accepted: [],
      rejected: [{ key: recordIdentity(record()), reason: "invalid signature" }],
    });
    const client = createSyncClient({
      endpoint: "https://sync.example",
      principal: PRINCIPAL,
      policy: POLICY,
      transport: refusing.port,
      now: () => NOW,
    });
    client.enqueue([record()]);
    const outcome = await client.flush();
    expect(outcome.ok).toBe(false);
    expect(outcome.rejected).toEqual([
      { key: recordIdentity(record()), reason: "invalid signature" },
    ]);
    expect(client.pending()).toEqual([]);
  });

  it("never records the token in envelopes or audit entries", async () => {
    const token = "super-secret-sync-token";
    const env = { [SYNC_TOKEN_ENV]: token };
    expect(readSyncToken(env)).toBe(token);

    const { port, batches } = transport({ accepted: [recordIdentity(record())], rejected: [] });
    const audit = new SyncAuditLog();
    const client = createSyncClient({
      endpoint: "https://sync.example",
      principal: PRINCIPAL,
      policy: POLICY,
      transport: port,
      now: () => NOW,
      audit,
    });
    client.enqueue([record()]);
    await client.flush();
    expect(JSON.stringify(batches)).not.toContain(token);
    expect(JSON.stringify(audit.entries())).not.toContain(token);
  });
});

describe("encryption at rest", () => {
  it("seals and opens with a 32-byte key and rejects tampering", () => {
    const key = Buffer.alloc(32, 7);
    const sealed = sealAtRest("sensitive record", key);
    expect(sealed.algorithm).toBe("aes-256-gcm");
    expect(openAtRest(sealed, key)).toBe("sensitive record");

    expect(() =>
      openAtRest({ ...sealed, data: Buffer.from("tampered").toString("base64") }, key),
    ).toThrow();
    expect(() => readAtRestKey({ SCHNEE_SYNC_AT_REST_KEY: "short" })).toThrow(/32 bytes/);
    expect(readAtRestKey({})).toBeUndefined();
  });
});

describe("knowledge conversion", () => {
  it("uses the record scope key and identity", () => {
    const knowledge = {
      id: "kn_1",
      version: 3,
      contentHash: "a".repeat(64),
      scope: { level: "repository", orgId: "org-a", repoId: "repo-a" },
      status: "active",
      updatedAt: NOW,
      approvalEpoch: 2,
    } as unknown as KnowledgeRecord;
    const mapped = syncRecordFromKnowledge(knowledge);
    expect(mapped).toEqual(
      expect.objectContaining({
        kind: "knowledge",
        id: "kn_1",
        version: 3,
        scopeKey: "org-a__repo-a",
        trust: "T1",
      }),
    );
  });
});
