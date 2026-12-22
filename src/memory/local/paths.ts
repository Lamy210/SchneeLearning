import { join } from "node:path";

/** Local SQLite database inside a repository (DATA-013). */
export function localDatabasePath(cwd: string): string {
  return join(cwd, ".schnee", "local", "schnee.db");
}
