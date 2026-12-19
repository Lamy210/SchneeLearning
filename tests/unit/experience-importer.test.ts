import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  classifyImportText,
  createGitHistorySource,
  createGitHubSource,
  createSessionExportSource,
  type ImportFailure,
  type ImportItem,
  type ImportSourceKind,
  type ImportSourcePort,
  previewImport,
  runImport,
} from "../../src/learning/import.js";

const NOW = "2026-12-19T00:00:00.000Z";
const CONSENT = {
  grantedBy: "user-1",
  grantedAt: NOW,
  scopeKey: "org-a__repo-a",
  source: "all" as const,
};

let dir: string | undefined;

afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

function source(
  kind: ImportSourceKind,
  items: ImportItem[],
  failures: ImportFailure[] = [],
): ImportSourcePort {
  return {
    source: kind,
    describe: () => ({ id: `${kind}-source`, source: kind }),
    async read() {
      return { items, failures };
    },
  };
}

describe("import classification", () => {
  it("never stores D3, keeps D2 local and defaults to D1", () => {
    expect(classifyImportText("-----BEGIN RSA PRIVATE KEY-----...")).toEqual({
      classification: "D3",
      detectors: ["private-key"],
    });
    expect(classifyImportText("contact me at dev@example.com")).toEqual({
      classification: "D2",
      detectors: ["email"],
    });
    expect(classifyImportText("token=supersecretvalue").classification).toBe("D2");
    expect(classifyImportText("cache keys must be documented")).toEqual({
      classification: "D1",
      detectors: [],
    });
    expect(classifyImportText("   ").classification).toBe("D0");
  });
});

describe("import preview and consent", () => {
  it("previews counts, size, period and secret risk without saving", async () => {
    const preview = await previewImport(
      [
        source("git", [
          { id: "c1", text: "fix: cache key", at: "2026-12-01T00:00:00.000Z" },
          { id: "c2", text: "add key -----BEGIN OPENSSH PRIVATE KEY-----" },
          { id: "c3", text: "mail dev@example.com" },
        ]),
      ],
      { from: "2026-12-01T00:00:00.000Z", to: NOW },
    );
    expect(preview.items).toBe(3);
    expect(preview.sources[0]?.source).toBe("git");
    expect(preview.secretRisk.d3).toBe(1);
    expect(preview.secretRisk.d2).toBe(1);
    expect(preview.secretRisk.detectors).toEqual(["email", "private-key"]);
    expect(preview.period).toEqual({ from: "2026-12-01T00:00:00.000Z", to: NOW });
  });

  it("refuses an import without consent and records consent in the audit", async () => {
    const sources = [source("git", [{ id: "c1", text: "fix" }])];
    await expect(runImport({ sources, now: NOW })).rejects.toThrow(/consent/);

    const result = await runImport({ sources, now: NOW, consent: CONSENT });
    expect(result.audit).toEqual({
      grantedBy: "user-1",
      grantedAt: NOW,
      scopeKey: "org-a__repo-a",
      source: "all",
      range: {},
      itemCount: 1,
      imported: 1,
      skipped: 0,
      rejected: 0,
      failed: 0,
    });
  });
});

describe("import conversion", () => {
  it("marks imports T2 review candidates with a re-evaluation date and no D3", async () => {
    const saved: string[] = [];
    const result = await runImport({
      sources: [
        source("session", [
          { id: "s1", text: "prefer tabs" },
          { id: "s2", text: "-----BEGIN PRIVATE KEY-----" },
          { id: "s3", text: "dev@example.com" },
        ]),
      ],
      now: NOW,
      consent: CONSENT,
      save: (item) => saved.push(item.sourceId),
    });
    expect(saved).toEqual(["s1", "s3"]);
    const [first, second] = result.imported;
    expect(first).toEqual(
      expect.objectContaining({
        trust: "T2",
        conversion: "review-candidate",
        classification: "D1",
        shareable: true,
        reviewAt: "2027-01-18T00:00:00.000Z",
      }),
    );
    expect(second?.classification).toBe("D2");
    expect(second?.shareable).toBe(false);
    expect(result.rejected).toEqual([
      expect.objectContaining({
        id: "s2",
        reason: expect.stringContaining("D3"),
        detectors: ["private-key"],
      }),
    ]);
  });

  it("dedupes by content hash within a run and across runs", async () => {
    const sources = [
      source("git", [
        { id: "c1", text: "same content" },
        { id: "c2", text: "same content" },
      ]),
    ];
    const first = await runImport({ sources, now: NOW, consent: CONSENT });
    expect(first.imported).toHaveLength(1);
    expect(first.skipped).toEqual([{ contentHash: expect.any(String), reason: "duplicate" }]);

    const second = await runImport({
      sources,
      now: NOW,
      consent: CONSENT,
      seen: first.checkpoint,
    });
    expect(second.imported).toHaveLength(0);
    expect(second.skipped[0]?.reason).toBe("already-processed");
    expect(second.checkpoint).toEqual(first.checkpoint);
  });
});

describe("import failure handling", () => {
  it("keeps successful items and records partial failures", async () => {
    const result = await runImport({
      sources: [
        source("pr", [{ id: "1", text: "PR one" }], [{ source: "pr", id: "2", error: "403" }]),
        source("review", [{ id: "r1", text: "review" }]),
      ],
      now: NOW,
      consent: CONSENT,
    });
    expect(result.imported.map((item) => item.sourceId)).toEqual(["1", "r1"]);
    expect(result.failures).toEqual([{ source: "pr", id: "2", error: "403" }]);
    expect(result.audit.failed).toBe(1);
  });

  it("records a throwing source without losing the others", async () => {
    const broken: ImportSourcePort = {
      source: "git",
      describe: () => ({ id: "broken", source: "git" }),
      async read() {
        throw new Error("git exploded");
      },
    };
    const result = await runImport({
      sources: [broken, source("session", [{ id: "s1", text: "ok" }])],
      now: NOW,
      consent: CONSENT,
    });
    expect(result.imported.map((item) => item.sourceId)).toEqual(["s1"]);
    expect(result.failures).toEqual([{ source: "git", error: "git exploded" }]);
  });
});

describe("documented import sources", () => {
  it("reads git history with a read-only command", async () => {
    const calls: string[][] = [];
    const git = createGitHistorySource({
      cwd: "/repo",
      run: (command, args) => {
        calls.push([command, ...args]);
        return "abc123\x1f2026-12-01T00:00:00.000Z\x1ffix: cache key\x1e";
      },
    });
    const { items } = await git.read({ from: "2026-12-01T00:00:00.000Z" });
    expect(items).toEqual([
      { id: "abc123", at: "2026-12-01T00:00:00.000Z", kind: "commit", text: "fix: cache key" },
    ]);
    expect(calls[0]?.[0]).toBe("git");
    expect(calls[0]?.[1]).toBe("log");
    expect(calls[0]).not.toContain("push");
    expect(calls[0]).not.toContain("reset");
  });

  it("reads merged PRs through gh and filters by the range", async () => {
    const calls: string[][] = [];
    const gh = createGitHubSource({
      kind: "pr",
      cwd: "/repo",
      run: (command, args) => {
        calls.push([command, ...args]);
        return JSON.stringify([
          { number: 1, title: "Old", body: "b", mergedAt: "2026-11-01T00:00:00.000Z" },
          { number: 2, title: "New", body: "b", mergedAt: "2026-12-10T00:00:00.000Z" },
        ]);
      },
    });
    const { items } = await gh.read({ from: "2026-12-01T00:00:00.000Z" });
    expect(items.map((item) => item.id)).toEqual(["2"]);
    expect(items[0]?.text).toContain("#2 New");
    // Existing gh auth is used by the CLI; the adapter never asks for a token.
    expect(calls[0]).toEqual([
      "gh",
      "pr",
      "list",
      "--state",
      "merged",
      "--limit",
      "50",
      "--json",
      "number,title,body,mergedAt,author",
    ]);
  });

  it("reads documented session exports and reports private formats as unsupported", async () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-import-"));
    writeFileSync(
      join(dir, "a.json"),
      JSON.stringify({
        sessionId: "s1",
        at: "2026-12-01T00:00:00.000Z",
        task: { title: "Fix cache" },
        decisions: [{ text: "keep the facade" }],
      }),
    );
    writeFileSync(join(dir, "b.json"), JSON.stringify({ internalFormat: true }));
    const session = createSessionExportSource({ directory: dir });
    const { items, failures } = await session.read({});
    expect(items).toEqual([
      {
        id: "s1",
        at: "2026-12-01T00:00:00.000Z",
        kind: "session",
        text: "Task: Fix cache\nDecision: keep the facade",
      },
    ]);
    expect(failures).toEqual([
      {
        source: "session",
        id: "b.json",
        error: "unsupported session export format (experimental, not supported)",
      },
    ]);
  });

  it("turns a missing directory into a failure, not a crash", async () => {
    const session = createSessionExportSource({ directory: "/definitely/missing" });
    const { items, failures } = await session.read({});
    expect(items).toEqual([]);
    expect(failures[0]?.error).toContain("ENOENT");
  });
});
