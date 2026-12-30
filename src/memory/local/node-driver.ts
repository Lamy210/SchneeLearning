import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import type { SqliteDriver, SqliteRunResult, SqliteStatement } from "./driver.js";

/**
 * Wraps a `node:sqlite` `DatabaseSync` instance behind the `SqliteDriver` port.
 * This is a thin adapter: it delegates every call directly and performs no
 * additional logic. Callers that need migrations, WAL enforcement or
 * transaction helpers should continue to use the functions in `db.ts`.
 */
export class NodeSqliteDriver implements SqliteDriver {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  exec(sql: string): void {
    this.db.exec(sql);
  }

  prepare(sql: string): SqliteStatement {
    const stmt = this.db.prepare(sql);
    return {
      // Port contract accepts unknown[]; node:sqlite requires SQLInputValue.
      // The adapter layer narrows via cast; callers must ensure valid types.
      run(...params: unknown[]): SqliteRunResult {
        const result = stmt.run(...(params as SQLInputValue[]));
        return { changes: Number(result.changes) };
      },
      get(...params: unknown[]): unknown {
        return stmt.get(...(params as SQLInputValue[]));
      },
      all(...params: unknown[]): unknown[] {
        return stmt.all(...(params as SQLInputValue[])) as unknown[];
      },
    };
  }

  close(): void {
    this.db.close();
  }
}
