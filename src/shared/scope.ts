import type { SchneeConfig } from "./config.js";
import { scopeKeyOf } from "./config.js";

/** Repository-level scope key from config, when both ids are present. */
export function repositoryScopeKey(config: SchneeConfig): string | undefined {
  if (!config.organizationId || !config.repositoryId) return undefined;
  return scopeKeyOf({
    level: "repository",
    orgId: config.organizationId,
    repoId: config.repositoryId,
  });
}
