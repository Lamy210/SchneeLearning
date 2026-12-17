import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { migrate, openDatabase } from "../../memory/local/db.js";
import { defaultConfig } from "../../shared/config.js";

export interface InitOptions {
  cwd: string;
  force?: boolean;
}

export interface InitResult {
  configPath: string;
  databasePath: string;
  applied: string[];
  createdConfig: boolean;
}

export function runInit(options: InitOptions): InitResult {
  const schneeDir = join(options.cwd, ".schnee");
  mkdirSync(join(schneeDir, "local"), { recursive: true, mode: 0o700 });
  chmodSync(schneeDir, 0o700);
  chmodSync(join(schneeDir, "local"), 0o700);

  const configPath = join(options.cwd, "schnee.config.json");
  let createdConfig = false;
  if (!existsSync(configPath) || options.force === true) {
    writeFileSync(configPath, `${JSON.stringify(defaultConfig(), null, 2)}\n`);
    createdConfig = true;
  }

  const databasePath = join(schneeDir, "local", "schnee.db");
  const db = openDatabase(databasePath);
  let applied: string[];
  try {
    applied = migrate(db);
  } finally {
    db.close();
    for (const file of [databasePath, `${databasePath}-wal`, `${databasePath}-shm`]) {
      if (existsSync(file)) chmodSync(file, 0o600);
    }
  }
  return { configPath, databasePath, applied, createdConfig };
}
