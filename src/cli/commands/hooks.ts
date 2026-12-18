import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { runHookPreflight } from "../../hooks/preflight.js";

export interface HooksPreflightOptions {
  cwd: string;
}

export interface HooksInstallOptions extends HooksPreflightOptions {
  /** Skip human confirmation when foreign hooks are present (use with care). */
  yes?: boolean;
}

export interface HooksInstallResult {
  installed: boolean;
  preflight: ReturnType<typeof runHookPreflight>;
}

function lefthookBin(cwd: string): string {
  const local = join(cwd, "node_modules", ".bin", "lefthook");
  if (existsSync(local)) return local;
  return "lefthook";
}

export function runHooksPreflight(
  options: HooksPreflightOptions,
): ReturnType<typeof runHookPreflight> {
  return runHookPreflight(options.cwd);
}

export function runHooksInstall(options: HooksInstallOptions): HooksInstallResult {
  const preflight = runHookPreflight(options.cwd);
  if (!preflight.ok && options.yes !== true) {
    return { installed: false, preflight };
  }

  execFileSync(lefthookBin(options.cwd), ["install"], {
    cwd: options.cwd,
    stdio: "inherit",
    encoding: "utf8",
  });
  return { installed: true, preflight };
}
