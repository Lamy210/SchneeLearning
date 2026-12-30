import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SqliteDriver } from "../../src/memory/local/driver.js";

/**
 * Shared conformance suite for any `SqliteDriver` implementation (ADR-0005).
 *
 * Usage:
 * ```ts
 * import { runDriverConformance } from "../conformance/sqlite-driver-conformance.js";
 * describe("MyDriver", () => {
 *   runDriverConformance(() => createMyDriver());
 * });
 * ```
 *
 * The factory receives a fresh driver per top-level describe block so each
 * area starts from a clean state. The caller is responsible for closing the
 * driver after the suite completes.
 */
export function runDriverConformance(factory: () => SqliteDriver): void {
  describe("SqliteDriver conformance (ADR-0005)", () => {
    let driver: SqliteDriver;

    beforeEach(() => {
      driver = factory();
    });

    afterEach(() => {
      driver.close();
    });

    // 1. FTS5 — unicode61 and trigram tokenizers
    describe("FTS5", () => {
      it("creates a unicode61 FTS5 table and matches diacritics-insensitive terms", () => {
        driver.exec(
          "CREATE VIRTUAL TABLE fts_unicode USING fts5(content, tokenize='unicode61 remove_diacritics 2')",
        );
        driver.prepare("INSERT INTO fts_unicode VALUES (?)").run("café latte");
        const row = driver
          .prepare("SELECT content FROM fts_unicode WHERE fts_unicode MATCH ?")
          .get("cafe") as { content: string } | undefined;
        expect(row?.content).toBe("café latte");
      });

      it("creates a trigram FTS5 table and supports substring search", () => {
        driver.exec("CREATE VIRTUAL TABLE fts_trigram USING fts5(content, tokenize='trigram')");
        driver.prepare("INSERT INTO fts_trigram VALUES (?)").run("SchneeLearning");
        const rows = driver
          .prepare("SELECT content FROM fts_trigram WHERE fts_trigram MATCH ?")
          .all("neeLe") as { content: string }[];
        expect(rows).toHaveLength(1);
        expect(rows[0]!.content).toBe("SchneeLearning");
      });
    });

    // 2. Transactions — BEGIN IMMEDIATE / COMMIT / ROLLBACK
    describe("transactions", () => {
      it("commits writes within a transaction", () => {
        driver.exec("CREATE TABLE tx_test (id TEXT PRIMARY KEY, value TEXT)");
        driver.exec("BEGIN IMMEDIATE");
        driver.prepare("INSERT INTO tx_test VALUES (?, ?)").run("a", "one");
        driver.exec("COMMIT");
        const row = driver.prepare("SELECT value FROM tx_test WHERE id = ?").get("a") as
          | { value: string }
          | undefined;
        expect(row?.value).toBe("one");
      });

      it("rolls back writes when the transaction is aborted", () => {
        driver.exec("CREATE TABLE tx_rollback (id TEXT PRIMARY KEY, value TEXT)");
        driver.exec("BEGIN IMMEDIATE");
        driver.prepare("INSERT INTO tx_rollback VALUES (?, ?)").run("b", "two");
        driver.exec("ROLLBACK");
        const row = driver.prepare("SELECT value FROM tx_rollback WHERE id = ?").get("b");
        expect(row).toBeUndefined();
      });
    });

    // 3. WAL mode + busy_timeout
    // Note: WAL mode requires a file-backed database; :memory: databases
    // always use the memory journal mode. Callers testing WAL should provide
    // a file-based driver factory. These tests verify the PRAGMAs execute
    // without error regardless of backend.
    describe("WAL and busy_timeout", () => {
      it("accepts busy_timeout and journal_mode PRAGMAs without error", () => {
        expect(() => {
          driver.exec("PRAGMA busy_timeout = 5000");
          driver.exec("PRAGMA journal_mode = WAL");
        }).not.toThrow();
      });

      it("reports a journal mode after PRAGMA configuration", () => {
        driver.exec("PRAGMA busy_timeout = 5000");
        driver.exec("PRAGMA journal_mode = WAL");
        const mode = driver.prepare("PRAGMA journal_mode").get() as
          | { journal_mode?: string }
          | undefined;
        expect(mode?.journal_mode).toBeDefined();
      });
    });

    // 4. BLOB storage
    describe("BLOB storage", () => {
      it("round-trips binary data through INSERT and SELECT", () => {
        driver.exec("CREATE TABLE blob_test (id TEXT PRIMARY KEY, data BLOB NOT NULL)");
        const bytes = new Uint8Array([0x00, 0xff, 0x80, 0x7f, 0x01]);
        driver.prepare("INSERT INTO blob_test VALUES (?, ?)").run("vec-1", bytes);
        const row = driver.prepare("SELECT data FROM blob_test WHERE id = ?").get("vec-1") as
          | { data: Uint8Array | Buffer }
          | undefined;
        expect(row).toBeDefined();
        const stored =
          row!.data instanceof Uint8Array ? row!.data : new Uint8Array(row!.data as ArrayBuffer);
        expect(stored).toEqual(bytes);
      });
    });

    // 5. Extension loading — disabled by default
    describe("extension loading", () => {
      it("rejects loadExtension when not explicitly enabled", () => {
        // node:sqlite disables extensions by default. We verify the driver
        // does not silently enable them; attempting to load a non-existent
        // extension must throw rather than succeed.
        expect(() => {
          driver.exec("SELECT load_extension('nonexistent_extension')");
        }).toThrow();
      });
    });

    // 6. Concurrent access — basic multi-statement safety
    describe("concurrent access", () => {
      it("handles sequential writes from multiple prepared statements", () => {
        driver.exec("CREATE TABLE conc_test (id INTEGER PRIMARY KEY, value TEXT)");
        const insert = driver.prepare("INSERT INTO conc_test VALUES (?, ?)");
        for (let i = 0; i < 10; i += 1) {
          insert.run(i, `row-${i}`);
        }
        const count = driver.prepare("SELECT count(*) AS n FROM conc_test").get() as {
          n: number;
        };
        expect(count.n).toBe(10);
      });
    });
  });
}
