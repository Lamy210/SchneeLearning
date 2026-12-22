import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { sha256 } from "../../src/shared/hash.js";
import { ExternalSkillCache } from "../../src/skill/external-cache.js";
import {
  type CatalogEntry,
  type CatalogFetcher,
  installExternalSkill,
  isSafeRelativePath,
  toQuarantinedSkillRecord,
  updatePinnedSkill,
  validateCatalogIndex,
} from "../../src/skill/external-catalog.js";
import { isAllowedTransition } from "../../src/skill/lifecycle.js";

const ORIGIN = "https://catalog.example";
const NOW = "2026-12-19T00:00:00.000Z";
const CONTENT = "# skill\nDoes the thing.\n";

let dir: string | undefined;

afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

function fetcher(content = CONTENT): CatalogFetcher & { urls: string[] } {
  const urls: string[] = [];
  return {
    urls,
    async fetchText(url) {
      urls.push(url);
      return content;
    },
  };
}

function entry(overrides: Partial<CatalogEntry> = {}): CatalogEntry {
  return {
    name: "cache-fix",
    version: "1.0.0",
    path: "skills/cache-fix/SKILL.md",
    hash: sha256(CONTENT),
    license: "MIT",
    author: "someone",
    commit: "abc123",
    ...overrides,
  };
}

describe("external catalog validation", () => {
  it("accepts valid entries and rejects cross-origin, traversal, duplicate and malformed entries", () => {
    const result = validateCatalogIndex({
      schemaVersion: 1,
      origin: ORIGIN,
      skills: [
        entry(),
        entry({ name: "absolute", path: "https://evil.example/x.md" }),
        entry({ name: "traversal", path: "../secrets.md" }),
        entry({ name: "dup-name" }),
        entry({ name: "dup-name" }),
        entry({ name: "bad-hash", hash: "xyz" }),
      ],
    });
    expect(result.origin).toBe(ORIGIN);
    expect(result.accepted.map((item) => item.name)).toEqual(["cache-fix", "dup-name"]);
    expect(result.rejected.map((item) => item.name).sort()).toEqual([
      "absolute",
      "bad-hash",
      "dup-name",
      "traversal",
    ]);
    expect(result.rejected.find((item) => item.name === "traversal")?.reason).toContain(
      "unsafe path",
    );
  });

  it("strips popularity metrics so they cannot become an approval basis", () => {
    const result = validateCatalogIndex({
      schemaVersion: 1,
      origin: ORIGIN,
      skills: [{ ...entry(), stars: 99999, downloads: 1000000 }],
    });
    const accepted = result.accepted[0] as Record<string, unknown>;
    expect(accepted.name).toBe("cache-fix");
    expect(accepted.stars).toBeUndefined();
    expect(accepted.downloads).toBeUndefined();
  });

  it("requires an https origin and a well-formed index", () => {
    expect(() =>
      validateCatalogIndex({ schemaVersion: 1, origin: "http://x", skills: [] }),
    ).toThrow(/https/);
    expect(() => validateCatalogIndex({ schemaVersion: 2 })).toThrow(/invalid catalog index/);
    expect(isSafeRelativePath("skills/a/SKILL.md")).toBe(true);
    for (const path of ["/abs", "../x", "a/./b", "a//b", "C:\\x", "https://x/y"]) {
      expect(isSafeRelativePath(path)).toBe(false);
    }
  });
});

describe("external skill install", () => {
  it("starts quarantined with pinned provenance and never executes content", async () => {
    const fetch = fetcher();
    const skill = await installExternalSkill({
      catalogOrigin: ORIGIN,
      entry: entry(),
      fetcher: fetch,
      now: NOW,
    });
    expect(fetch.urls).toEqual([`${ORIGIN}/skills/cache-fix/SKILL.md`]);
    expect(skill.status).toBe("quarantined");
    expect(skill.executable).toBe(false);
    expect(skill.analysis).toEqual({ findings: [], worstSeverity: "none" });
    expect(skill.content).toBe(CONTENT);
    expect(skill.provenance).toEqual({
      catalogUrl: `${ORIGIN}/skills/cache-fix/SKILL.md`,
      author: "someone",
      version: "1.0.0",
      commit: "abc123",
      contentHash: sha256(CONTENT),
      license: "MIT",
      fetchedAt: NOW,
    });
  });

  it("refuses hash mismatches, missing licenses, incompatible licenses and cross-origin paths", async () => {
    await expect(
      installExternalSkill({
        catalogOrigin: ORIGIN,
        entry: entry({ hash: "a".repeat(64) }),
        fetcher: fetcher(),
        now: NOW,
      }),
    ).rejects.toThrow(/hash mismatch/);

    await expect(
      installExternalSkill({
        catalogOrigin: ORIGIN,
        entry: entry({ license: undefined }),
        fetcher: fetcher(),
        now: NOW,
      }),
    ).rejects.toThrow(/license is missing/);

    await expect(
      installExternalSkill({
        catalogOrigin: ORIGIN,
        entry: entry({ license: "GPL-3.0-only" }),
        fetcher: fetcher(),
        now: NOW,
      }),
    ).rejects.toThrow(/not compatible/);

    await expect(
      installExternalSkill({
        catalogOrigin: ORIGIN,
        entry: entry({ path: "https://evil.example/x.md" }),
        fetcher: fetcher(),
        now: NOW,
      }),
    ).rejects.toThrow(/unsafe path/);
  });

  it("bridges to the quarantine flow, where only a human can activate", async () => {
    const skill = await installExternalSkill({
      catalogOrigin: ORIGIN,
      entry: entry(),
      fetcher: fetcher(),
      now: NOW,
    });
    const record = toQuarantinedSkillRecord(skill, {
      id: "sk_ext",
      lineageId: "lin_ext",
      scopeKey: "org-a__repo-a",
      now: NOW,
    });
    expect(record.status).toBe("quarantined");
    expect(record.approvalEpoch).toBe(0);
    expect(record.history[0]?.to).toBe("quarantined");
    expect(isAllowedTransition("quarantined", "active")).toBe(true);
    // Activation still goes through transition(), which requires a human actor.
    expect(record.manifestDigest).toMatch(/^[a-f0-9]{64}$/);
  });

  it("keeps the pinned version until an explicit update starts a review", async () => {
    const installed = await installExternalSkill({
      catalogOrigin: ORIGIN,
      entry: entry(),
      fetcher: fetcher(),
      now: NOW,
    });

    const implicit = await updatePinnedSkill({
      installed,
      entry: entry({ version: "2.0.0" }),
      fetcher: fetcher(),
      now: NOW,
      explicit: false,
    });
    expect(implicit.updated).toBe(false);
    expect(implicit.skill.provenance.version).toBe("1.0.0");

    const same = await updatePinnedSkill({
      installed,
      entry: entry(),
      fetcher: fetcher(),
      now: NOW,
      explicit: true,
    });
    expect(same.updated).toBe(false);

    const nextContent = "# skill v2\n";
    const updated = await updatePinnedSkill({
      installed,
      entry: entry({ version: "2.0.0", hash: sha256(nextContent) }),
      fetcher: fetcher(nextContent),
      now: "2026-12-20T00:00:00.000Z",
      explicit: true,
    });
    expect(updated.updated).toBe(true);
    expect(updated.reviewRequired).toBe(true);
    expect(updated.skill.status).toBe("quarantined");
    expect(updated.skill.provenance.version).toBe("2.0.0");
  });
});

describe("external skill offline cache", () => {
  it("lists and reads imported skills without the network", async () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-ext-"));
    const cache = new ExternalSkillCache(join(dir, "cache"));
    const skill = await installExternalSkill({
      catalogOrigin: ORIGIN,
      entry: entry(),
      fetcher: fetcher(),
      now: NOW,
    });
    cache.save(skill);

    // No fetcher exists past this point: reads are purely local.
    expect(cache.list().map((item) => item.name)).toEqual(["cache-fix"]);
    expect(cache.get("cache-fix")?.content).toBe(CONTENT);
    expect(cache.get("missing")).toBeUndefined();
  });

  it("refuses tampered content and unsafe cache segments", async () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-ext-"));
    const cache = new ExternalSkillCache(join(dir, "cache"));
    const skill = await installExternalSkill({
      catalogOrigin: ORIGIN,
      entry: entry(),
      fetcher: fetcher(),
      now: NOW,
    });
    const target = cache.save(skill);
    writeFileSync(join(target, "SKILL.md"), "tampered");
    expect(() => cache.get("cache-fix")).toThrow(/hash check/);
    expect(readFileSync(join(target, "provenance.json"), "utf8")).toContain('"version": "1.0.0"');

    expect(() => cache.save({ ...skill, name: "../escape" })).toThrow(/unsafe cache segment/);
  });
});
