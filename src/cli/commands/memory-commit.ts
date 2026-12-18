import { relative, resolve } from "node:path";
import { assertRepoRelativeSchneePath, commitSchneePathsOnly } from "../../memory/git/commit.js";
import { normalizeRepoRelative } from "../../memory/git/paths.js";

export interface MemoryCommitOptions {
  cwd: string;
  message: string;
  paths: readonly string[];
}

export function runMemoryCommit(options: MemoryCommitOptions): void {
  const cwd = resolve(options.cwd);
  const paths = options.paths.map((path) => {
    const abs = resolve(cwd, path);
    const rel = normalizeRepoRelative(relative(cwd, abs));
    return assertRepoRelativeSchneePath(rel);
  });
  const result = commitSchneePathsOnly({ cwd, paths, message: options.message });
  console.log(`commit: ${result.commitSha.slice(0, 12)} paths=${result.paths.length}`);
  if (result.preservedForeignStaged.length > 0) {
    console.log(`preserved foreign staged: ${result.preservedForeignStaged.join(", ")}`);
  }
}
