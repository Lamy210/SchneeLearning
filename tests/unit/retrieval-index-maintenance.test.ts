import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { MIGRATIONS, migrate } from "../../src/memory/local/db.js";
import { SearchEngine } from "../../src/retrieval/engine.js";

const SCOPE = "org-a__repo-a";

function database(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  migrate(db);
  return db;
}

function count(db: DatabaseSync, sql: string): number {
  return (db.prepare(sql).get() as { n: number }).n;
}

function counts(db: DatabaseSync): { fts: number; mapped: number } {
  const fts = count(db, "SELECT COUNT(*) AS n FROM doc_bm25");
  const mapped = count(db, "SELECT COUNT(*) AS n FROM doc_bm25_map");
  expect(count(db, "SELECT COUNT(*) AS n FROM doc_trigram_map")).toBe(mapped);
  // Both directions: every FTS row is mapped and every map row has an FTS row.
  for (const [ftsTable, mapTable] of [
    ["doc_bm25", "doc_bm25_map"],
    ["doc_trigram", "doc_trigram_map"],
  ] as const) {
    expect(
      count(
        db,
        `SELECT COUNT(*) AS n FROM ${ftsTable} f LEFT JOIN ${mapTable} m ON m.fts_rowid = f.rowid WHERE m.id IS NULL`,
      ),
    ).toBe(0);
    expect(
      count(
        db,
        `SELECT COUNT(*) AS n FROM ${mapTable} m LEFT JOIN ${ftsTable} f ON f.rowid = m.fts_rowid WHERE f.rowid IS NULL`,
      ),
    ).toBe(0);
  }
  return { fts, mapped };
}

function lesson(id: string, text: string) {
  return { id, kind: "lesson", scopeKey: SCOPE, title: "cache", text };
}

describe("FTS rowid mapping", () => {
  it("keeps one mapped FTS row per document across upserts", () => {
    const db = database();
    try {
      const engine = new SearchEngine(db);
      engine.upsertDocument(lesson("d1", "alpha tokenone"));
      engine.upsertDocument(lesson("d2", "beta tokentwo"));
      expect(counts(db)).toEqual({ fts: 2, mapped: 2 });

      // Re-indexing the same id replaces its rows instead of appending.
      engine.upsertDocument(lesson("d1", "gamma tokenthree"));
      expect(counts(db)).toEqual({ fts: 2, mapped: 2 });
      expect(engine.search("tokenone", { scopeKey: SCOPE, limit: 5 }).hits).toHaveLength(0);
      expect(
        engine
          .search("tokenthree", { scopeKey: SCOPE, limit: 5 })
          .hits.map((hit) => hit.documentId),
      ).toEqual(["d1"]);
    } finally {
      db.close();
    }
  });

  it("removes the FTS rows when a document is removed and allows id reuse", () => {
    const db = database();
    try {
      const engine = new SearchEngine(db);
      engine.upsertDocument(lesson("d1", "alpha tokenone"));
      engine.upsertDocument(lesson("d2", "beta tokentwo"));
      engine.removeDocument("d1");
      expect(counts(db)).toEqual({ fts: 1, mapped: 1 });
      expect(engine.search("tokenone", { scopeKey: SCOPE, limit: 5 }).hits).toHaveLength(0);
      expect(engine.search("tokentwo", { scopeKey: SCOPE, limit: 5 }).hits).toHaveLength(1);

      // FTS5 may reuse the freed rowid: the map must follow it.
      engine.upsertDocument(lesson("d1", "delta tokenfour"));
      expect(counts(db)).toEqual({ fts: 2, mapped: 2 });
      expect(
        engine.search("tokenfour", { scopeKey: SCOPE, limit: 5 }).hits.map((hit) => hit.documentId),
      ).toEqual(["d1"]);

      // Removing an unknown id is a no-op.
      engine.removeDocument("missing");
      expect(counts(db)).toEqual({ fts: 2, mapped: 2 });
    } finally {
      db.close();
    }
  });

  it("backfills the map for a database written before the migration", () => {
    const db = new DatabaseSync(":memory:");
    try {
      db.exec("CREATE TABLE schema_migrations (id TEXT PRIMARY KEY, applied_at TEXT NOT NULL)");
      for (const migration of MIGRATIONS.slice(0, 4)) {
        db.exec(migration.sql);
        db.prepare("INSERT INTO schema_migrations (id, applied_at) VALUES (?, ?)").run(
          migration.id,
          "2026-01-01T00:00:00.000Z",
        );
      }
      const insertBm25 = db.prepare(
        "INSERT INTO doc_bm25 (id, title, body, tags) VALUES (?, ?, ?, ?)",
      );
      insertBm25.run("legacy-1", "t", "alpha", "");
      db.prepare("INSERT INTO doc_trigram (id, body) VALUES (?, ?)").run("legacy-1", "alpha");
      // Duplicates left by an old crash between DELETE and INSERT.
      insertBm25.run("dup", "t", "first", "");
      db.prepare("INSERT INTO doc_trigram (id, body) VALUES (?, ?)").run("dup", "first");
      insertBm25.run("dup", "t", "second", "");
      db.prepare("INSERT INTO doc_trigram (id, body) VALUES (?, ?)").run("dup", "second");

      expect(migrate(db)).toEqual([
        "0005_fts_rowid_map",
        "0006_learning_sessions",
        "0007_nonce_consumptions",
      ]);
      const mapped = db
        .prepare(
          "SELECT m.id AS id, b.body AS body FROM doc_bm25_map m JOIN doc_bm25 b ON b.rowid = m.fts_rowid ORDER BY m.id",
        )
        .all();
      expect(mapped).toEqual([
        { id: "dup", body: "second" },
        { id: "legacy-1", body: "alpha" },
      ]);
      expect(counts(db)).toEqual({ fts: 2, mapped: 2 });

      // The engine can keep using a migrated database.
      const engine = new SearchEngine(db);
      engine.upsertDocument(lesson("legacy-1", "beta tokenfive"));
      engine.removeDocument("legacy-1");
      expect(counts(db)).toEqual({ fts: 1, mapped: 1 });
    } finally {
      db.close();
    }
  });
});
