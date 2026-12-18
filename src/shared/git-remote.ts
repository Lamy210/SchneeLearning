import { execFileSync } from "node:child_process";

/** Parses organization and repository name from a common Git remote URL shape. */
export function parseGitRemoteUrl(
  remote: string,
): { organizationId: string; repositoryId: string } | undefined {
  const trimmed = remote.trim();
  const match = /[:/]([^/]+)\/([^/.]+?)(?:\.git)?$/.exec(trimmed);
  const organizationId = match?.[1];
  const repositoryId = match?.[2];
  if (!organizationId || !repositoryId) return undefined;
  return { organizationId, repositoryId };
}

/**
 * Reads `origin` when the cwd is a Git work tree. Used by `schnee init` so
 * organizationId/repositoryId are filled without manual config.
 */
export function inferGitRepositoryIds(cwd: string): {
  organizationId?: string;
  repositoryId?: string;
} {
  try {
    const inside = execFileSync("git", ["rev-parse", "--is-inside-work-tree"], {
      cwd,
      encoding: "utf8",
    }).trim();
    if (inside !== "true") return {};
    const remote = execFileSync("git", ["remote", "get-url", "origin"], {
      cwd,
      encoding: "utf8",
    });
    const parsed = parseGitRemoteUrl(remote);
    return parsed ?? {};
  } catch {
    return {};
  }
}
