import { resolve } from "node:path";
import { verifyGovernanceChain } from "../../governance/chain.js";
import {
  advanceGovernanceWatermark,
  evaluateGovernanceTrust,
  readGovernanceWatermark,
} from "../../governance/watermark.js";
import { loadConfig } from "../../shared/config.js";
import { repositoryScopeKey } from "../../shared/scope.js";

export interface GovCommandOptions {
  cwd: string;
  scopeKey?: string;
}

function resolveScopeKey(cwd: string, scopeKey?: string): string {
  if (scopeKey) return scopeKey;
  const config = loadConfig(cwd);
  const repo = repositoryScopeKey(config);
  if (!repo) throw new Error("scopeKey required or set organizationId/repositoryId in config");
  return repo;
}

export function runGovStatus(options: GovCommandOptions): void {
  const cwd = resolve(options.cwd);
  const scopeKey = resolveScopeKey(cwd, options.scopeKey);
  const chain = verifyGovernanceChain(cwd, scopeKey);
  const trust = evaluateGovernanceTrust(cwd, scopeKey);
  const watermark = readGovernanceWatermark(cwd, scopeKey);
  console.log(`scope: ${scopeKey}`);
  console.log(`chain: ${chain.ok ? "valid" : `invalid (${chain.errors.join("; ")})`}`);
  console.log(`trust: ${trust.level}${trust.detail ? ` (${trust.detail})` : ""}`);
  if (watermark) {
    console.log(
      `watermark: position=${watermark.chainPosition} head=${watermark.chainHeadHash.slice(0, 12)}… verifiedAt=${watermark.verifiedAt}`,
    );
  } else {
    console.log("watermark: none");
  }
  if (!chain.ok || trust.level === "rollback") process.exitCode = 1;
}

export function runGovWatermarkAdvance(options: GovCommandOptions): void {
  const cwd = resolve(options.cwd);
  const scopeKey = resolveScopeKey(cwd, options.scopeKey);
  const watermark = advanceGovernanceWatermark(cwd, scopeKey);
  console.log(
    `watermark advanced: position=${watermark.chainPosition} head=${watermark.chainHeadHash.slice(0, 12)}…`,
  );
}
