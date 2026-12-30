/**
 * SqliteDriver port (ADR-0005).
 *
 * A minimal abstraction over SQLite that decouples business logic from any
 * particular driver (`node:sqlite`, `bun:sqlite`, `better-sqlite3`). Every
 * adapter must satisfy this contract; conformance tests verify the six areas
 * called out in the ADR (FTS5, transactions, WAL, BLOBs, extension loading,
 * concurrent access).
 */

/** Result of a write operation. */
export interface SqliteRunResult {
  /** Number of rows inserted, updated or deleted. */
  changes: number;
}

/** A prepared statement bound to a driver. */
export interface SqliteStatement {
  /** Executes an INSERT/UPDATE/DELETE and returns the change count. */
  run(...params: unknown[]): SqliteRunResult;
  /** Returns the first matching row, or undefined when none match. */
  get(...params: unknown[]): unknown;
  /** Returns all matching rows. */
  all(...params: unknown[]): unknown[];
}

/**
 * Port for a synchronous SQLite connection. Implementations wrap a specific
 * driver while preserving the semantics SchneeLearning relies on:
 *   - PRAGMA support (busy_timeout, journal_mode, synchronous, foreign_keys)
 *   - FTS5 virtual tables with unicode61 and trigram tokenizers
 *   - BEGIN IMMEDIATE / COMMIT / ROLLBACK transaction control
 *   - BLOB storage for vectors and feature data
 *   - Placeholder-only SQL (no string interpolation)
 */
export interface SqliteDriver {
  /** Runs raw SQL (DDL, PRAGMAs, transaction control). No result set. */
  exec(sql: string): void;
  /** Prepares a parameterized statement. */
  prepare(sql: string): SqliteStatement;
  /** Closes the underlying connection. Safe to call more than once. */
  close(): void;
}
