import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { initLocalGovernance } from "../../governance/init.js";
import { migrate, openDatabase } from "../../memory/local/db.js";
import { defaultConfig, parseConfig } from "../../shared/config.js";
import { inferGitRepositoryIds } from "../../shared/git-remote.js";
import { repositoryScopeKey } from "../../shared/scope.js";

export interface InitOptions {
  cwd: string;
  force?: boolean;
}

export interface InitResult {
  configPath: string;
  databasePath: string;
  applied: string[];
  createdConfig: boolean;
  governanceCreated: boolean;
}

export function runInit(options: InitOptions): InitResult {
  const schneeDir = join(options.cwd, ".schnee");
  mkdirSync(join(schneeDir, "local"), { recursive: true, mode: 0o700 });
  chmodSync(schneeDir, 0o700);
  chmodSync(join(schneeDir, "local"), 0o700);

  const configPath = join(options.cwd, "schnee.config.json");
  let createdConfig = false;
  if (!existsSync(configPath) || options.force === true) {
    const inferred = inferGitRepositoryIds(options.cwd);
    const config = parseConfig({
      ...defaultConfig(),
      ...(inferred.organizationId ? { organizationId: inferred.organizationId } : {}),
      ...(inferred.repositoryId ? { repositoryId: inferred.repositoryId } : {}),
    });
    writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);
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

  // GOV-015: establish local operator principal, narrow ingest grant, and initial watermark.
  let governanceCreated = false;
  const config = parseConfig(JSON.parse(readFileSync(configPath, "utf8")));
  const scopeKey = repositoryScopeKey(config);
  if (scopeKey) {
    const govResult = initLocalGovernance({ cwd: options.cwd, scopeKey });
    governanceCreated = govResult.created;
  }

  return { configPath, databasePath, applied, createdConfig, governanceCreated };
}
