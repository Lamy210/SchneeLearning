import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { sha256 } from "../../src/shared/hash.js";
import type { ApprovalBinding, SkillVersionRecord } from "../../src/skill/record.js";
import {
  exportActiveSkills,
  isAllowedExportDir,
  SKILL_ENTRY_FILE,
  SKILL_MANIFEST_FILE,
  type SkillDelivery,
  SkillRegistry,
  selectExportableSkills,
  verifySkillExport,
} from "../../src/skill/registry.js";
import { parseSkillMd } from "../../src/skill/skill-md.js";

const SCOPE = "org-a__repo-a";
const NOW = "2026-12-19T00:00:00.000Z";

let dir: string | undefined;

afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

function record(overrides: Partial<SkillVersionRecord> = {}): SkillVersionRecord {
  return {
    id: "sk_1",
    lineageId: "lin_1",
    name: "cache-fix",
    version: 1,
    status: "active",
    statusVersion: 5,
    approvalEpoch: 2,
    contentHash: "c".repeat(64),
    manifestDigest: "m".repeat(64),
    classification: "D1",
    risk: "R1",
    capabilities: [],
    scopeKey: SCOPE,
    appliesWhen: ["cache miss"],
    notAppliesWhen: [],
    requires: [],
    conflictsWith: [],
    generatedByPrincipalId: "agent-1",
    history: [],
    ...overrides,
  };
}

function approval(overrides: Partial<ApprovalBinding> = {}): ApprovalBinding {
  return {
    approvalId: "ap_1",
    subjectId: "sk_1",
    subjectVersion: 1,
    contentHash: "c".repeat(64),
    manifestDigest: "m".repeat(64),
    approvalEpoch: 2,
    risk: "R1",
    expiresAt: "2099-01-01T00:00:00.000Z",
    approverPrincipalId: "user-1",
    approverRole: "approver",
    ...overrides,
  };
}

function registryWith(entries: { record: SkillVersionRecord; approval?: ApprovalBinding }[]) {
  const registry = new SkillRegistry();
  for (const entry of entries) registry.register(entry.record, entry.approval);
  return registry;
}

describe("skill export selection", () => {
  const allow = () => true;

  it("exports only active, approved and authorized skills", () => {
    const { exportable, skipped } = selectExportableSkills({
      entries: [
        { record: record(), approval: approval() },
        {
          record: record({ id: "sk_2", lineageId: "lin_2" }),
          approval: approval({ subjectId: "sk_2" }),
        },
        {
          record: record({ id: "sk_3", status: "pending_approval" }),
          approval: approval({ subjectId: "sk_3" }),
        },
        { record: record({ id: "sk_4" }) },
        {
          record: record({ id: "sk_5", scopeKey: "org-b__repo-b" }),
          approval: approval({ subjectId: "sk_5" }),
        },
      ],
      scopeKey: SCOPE,
      isAuthorized: allow,
      now: NOW,
    });
    expect(exportable.map((entry) => entry.record.id)).toEqual(["sk_1", "sk_2"]);
    expect(skipped.map((entry) => entry.id)).toEqual(
      expect.arrayContaining(["sk_3", "sk_4", "sk_5"]),
    );
  });

  it("rejects expired, mismatched and unauthorized approvals", () => {
    const entries = [
      { record: record(), approval: approval({ expiresAt: "2020-01-01T00:00:00.000Z" }) },
      {
        record: record({ id: "sk_2" }),
        approval: approval({ subjectId: "sk_2", manifestDigest: "x".repeat(64) }),
      },
      {
        record: record({ id: "sk_3" }),
        approval: approval({ subjectId: "sk_3", approvalEpoch: 1 }),
      },
      { record: record({ id: "sk_4" }), approval: approval({ subjectId: "sk_4" }) },
    ];
    const { exportable, skipped } = selectExportableSkills({
      entries,
      scopeKey: SCOPE,
      isAuthorized: (item) => item.id !== "sk_4",
      now: NOW,
    });
    expect(exportable).toEqual([]);
    expect(skipped.map((entry) => entry.reason)).toEqual(
      expect.arrayContaining([
        "approval expired",
        "approval manifest",
        "approval epoch",
        "unauthorized",
      ]),
    );
  });

  it("keeps only the highest version per lineage", () => {
    const { exportable, skipped } = selectExportableSkills({
      entries: [
        { record: record({ version: 1 }), approval: approval() },
        {
          record: record({ id: "sk_2", version: 2 }),
          approval: approval({ subjectId: "sk_2", subjectVersion: 2 }),
        },
      ],
      scopeKey: SCOPE,
      isAuthorized: allow,
      now: NOW,
    });
    expect(exportable.map((entry) => entry.record.id)).toEqual(["sk_2"]);
    expect(skipped.some((entry) => entry.reason.includes("superseded"))).toBe(true);
  });
});

describe("skill export", () => {
  it("writes files plus a manifest and verifies cleanly", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-skills-"));
    const target = join(dir, "skills");
    const registry = registryWith([{ record: record(), approval: approval() }]);
    const outcome = exportActiveSkills({
      registry,
      scopeKey: SCOPE,
      targetDir: target,
      isAuthorized: () => true,
      now: NOW,
    });
    expect(outcome.written).toEqual(["sk_1"]);
    const exported = readFileSync(join(target, "sk_1", SKILL_ENTRY_FILE), "utf8");
    expect(exported).toContain("cache-fix");
    // The production renderer emits standard frontmatter only (SKL-001).
    expect(Object.keys(parseSkillMd(exported).frontmatter).sort()).toEqual(["description", "name"]);
    expect(
      JSON.parse(readFileSync(join(target, SKILL_MANIFEST_FILE), "utf8")).entries,
    ).toHaveLength(1);
    expect(verifySkillExport(target)).toEqual(expect.objectContaining({ ok: true }));
  });

  it("removes a previously exported skill that is no longer exportable", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-skills-"));
    const target = join(dir, "skills");
    const registry = registryWith([{ record: record(), approval: approval() }]);
    exportActiveSkills({
      registry,
      scopeKey: SCOPE,
      targetDir: target,
      isAuthorized: () => true,
      now: NOW,
    });

    registry.register(record({ status: "revoked" }), approval());
    const outcome = exportActiveSkills({
      registry,
      scopeKey: SCOPE,
      targetDir: target,
      isAuthorized: () => true,
      now: NOW,
    });
    expect(outcome.removed).toEqual(["sk_1"]);
    expect(verifySkillExport(target)).toEqual(expect.objectContaining({ ok: true, entries: [] }));
  });

  it("never overwrites a foreign file", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-skills-"));
    const target = join(dir, "skills");
    mkdirSync(join(target, "sk_1"), { recursive: true });
    writeFileSync(join(target, "sk_1", SKILL_ENTRY_FILE), "user-owned\n");
    const registry = registryWith([{ record: record(), approval: approval() }]);
    const outcome = exportActiveSkills({
      registry,
      scopeKey: SCOPE,
      targetDir: target,
      isAuthorized: () => true,
      now: NOW,
    });
    expect(outcome.written).toEqual([]);
    expect(outcome.skipped).toContainEqual({ id: "sk_1", reason: "foreign file" });
    expect(readFileSync(join(target, "sk_1", SKILL_ENTRY_FILE), "utf8")).toBe("user-owned\n");
  });

  it("detects tampered and unmanifested skills in the load path", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-skills-"));
    const target = join(dir, "skills");
    const registry = registryWith([{ record: record(), approval: approval() }]);
    exportActiveSkills({
      registry,
      scopeKey: SCOPE,
      targetDir: target,
      isAuthorized: () => true,
      now: NOW,
    });

    writeFileSync(join(target, "sk_1", SKILL_ENTRY_FILE), "tampered\n");
    mkdirSync(join(target, "sk_unapproved"));
    writeFileSync(join(target, "sk_unapproved", SKILL_ENTRY_FILE), "rogue\n");

    const verification = verifySkillExport(target);
    expect(verification.ok).toBe(false);
    expect(verification.violations).toEqual(
      expect.arrayContaining([
        expect.stringContaining("file changed after export"),
        expect.stringContaining("not in the manifest"),
      ]),
    );
  });

  it("restricts the export to requested ids and keeps the manifest consistent", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-skills-"));
    const target = join(dir, "skills");
    const registry = registryWith([
      { record: record(), approval: approval() },
      {
        record: record({ id: "sk_2", lineageId: "lin_2" }),
        approval: approval({ subjectId: "sk_2" }),
      },
    ]);
    const outcome = exportActiveSkills({
      registry,
      scopeKey: SCOPE,
      targetDir: target,
      isAuthorized: () => true,
      now: NOW,
      onlyIds: ["sk_2"],
    });
    expect(outcome.written).toEqual(["sk_2"]);
    expect(outcome.entries.map((entry) => entry.id)).toEqual(["sk_2"]);
    expect(existsSync(join(target, "sk_1"))).toBe(false);
    expect(verifySkillExport(target)).toEqual(expect.objectContaining({ ok: true }));
  });

  it("previews with dryRun without touching the filesystem", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-skills-"));
    const target = join(dir, "skills");
    const registry = registryWith([{ record: record(), approval: approval() }]);
    const preview = exportActiveSkills({
      registry,
      scopeKey: SCOPE,
      targetDir: target,
      isAuthorized: () => true,
      now: NOW,
      dryRun: true,
    });
    expect(preview.written).toEqual(["sk_1"]);
    expect(existsSync(target)).toBe(false);

    exportActiveSkills({
      registry,
      scopeKey: SCOPE,
      targetDir: target,
      isAuthorized: () => true,
      now: NOW,
    });
    const removalPreview = exportActiveSkills({
      registry: registryWith([{ record: record({ status: "revoked" }), approval: approval() }]),
      scopeKey: SCOPE,
      targetDir: target,
      isAuthorized: () => true,
      now: NOW,
      dryRun: true,
    });
    expect(removalPreview.removed).toEqual(["sk_1"]);
    expect(existsSync(join(target, "sk_1", SKILL_ENTRY_FILE))).toBe(true);
  });
});

describe("delivery modes (SKL-012)", () => {
  function setup() {
    dir = mkdtempSync(join(tmpdir(), "schnee-skills-"));
    const target = join(dir, "skills");
    const registry = registryWith([
      { record: record(), approval: approval() },
      {
        record: record({ id: "sk_exec", lineageId: "lin_exec", capabilities: ["run-scripts"] }),
        approval: approval({ subjectId: "sk_exec" }),
      },
      {
        record: record({ id: "sk_r2", lineageId: "lin_r2", risk: "R2" }),
        approval: approval({ subjectId: "sk_r2", risk: "R2" }),
      },
    ]);
    return { target, registry };
  }

  it("defaults to managed delivery", () => {
    const { target, registry } = setup();
    const outcome = exportActiveSkills({
      registry,
      scopeKey: SCOPE,
      targetDir: target,
      isAuthorized: () => true,
      allowedDirs: [target],
      now: NOW,
    });
    expect([...outcome.written].sort()).toEqual(["sk_1", "sk_exec", "sk_r2"]);
  });

  it("refuses executable and R2 skills when the client cannot revalidate", () => {
    const { target, registry } = setup();
    const outcome = exportActiveSkills({
      registry,
      scopeKey: SCOPE,
      targetDir: target,
      isAuthorized: () => true,
      allowedDirs: [target],
      delivery: "native-compat",
      now: NOW,
    });
    expect(outcome.written).toEqual(["sk_1"]);
    expect(outcome.skipped).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "sk_exec",
          reason: expect.stringMatching(/cannot revalidate/),
        }),
        expect.objectContaining({
          id: "sk_r2",
          reason: expect.stringMatching(/cannot revalidate/),
        }),
      ]),
    );
    expect(existsSync(join(target, "sk_exec"))).toBe(false);
    expect(existsSync(join(target, "sk_r2"))).toBe(false);
  });
});

describe("native compat capability policy (SKL-012)", () => {
  function capabilityEntry(capability: string, id: string) {
    return {
      record: record({ id, lineageId: `lin_${id}`, capabilities: [capability] }),
      approval: approval({ subjectId: id }),
    };
  }

  it("allows read-only capabilities and refuses the rest, including unknown ones", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-skills-"));
    const target = join(dir, "skills");
    const registry = registryWith([
      capabilityEntry("read-files", "sk_read"),
      capabilityEntry("spawn-agents", "sk_agents"),
      capabilityEntry("network", "sk_net"),
      capabilityEntry("future-capability", "sk_future"),
    ]);
    const outcome = exportActiveSkills({
      registry,
      scopeKey: SCOPE,
      targetDir: target,
      isAuthorized: () => true,
      allowedDirs: [target],
      delivery: "native-compat",
      now: NOW,
    });
    expect(outcome.written).toEqual(["sk_read"]);
    expect(outcome.skipped.map((entry) => entry.id).sort()).toEqual([
      "sk_agents",
      "sk_future",
      "sk_net",
    ]);
  });

  it("removes a managed export when switching to compat", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-skills-"));
    const target = join(dir, ".agents", "skills");
    const registry = registryWith([capabilityEntry("run-scripts", "sk_exec")]);
    const first = exportActiveSkills({
      registry,
      scopeKey: SCOPE,
      targetDir: target,
      isAuthorized: () => true,
      allowedDirs: [target],
      now: NOW,
    });
    expect(first.written).toEqual(["sk_exec"]);
    const second = exportActiveSkills({
      registry,
      scopeKey: SCOPE,
      targetDir: target,
      isAuthorized: () => true,
      allowedDirs: [target],
      delivery: "native-compat",
      now: NOW,
    });
    expect(second.written).toEqual([]);
    expect(second.removed).toEqual(["sk_exec"]);
    expect(existsSync(join(target, "sk_exec"))).toBe(false);
    const manifest = JSON.parse(readFileSync(join(target, SKILL_MANIFEST_FILE), "utf8")) as {
      entries: { id: string }[];
    };
    expect(manifest.entries).toEqual([]);
  });

  it("does not write in a compat dry run", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-skills-"));
    const target = join(dir, "skills");
    const registry = registryWith([{ record: record(), approval: approval() }]);
    const outcome = exportActiveSkills({
      registry,
      scopeKey: SCOPE,
      targetDir: target,
      isAuthorized: () => true,
      allowedDirs: [target],
      delivery: "native-compat",
      dryRun: true,
      now: NOW,
    });
    expect(outcome.written).toEqual(["sk_1"]);
    expect(existsSync(target)).toBe(false);
  });

  it("rejects an unknown delivery value", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-skills-"));
    const target = join(dir, "skills");
    const registry = registryWith([{ record: record(), approval: approval() }]);
    expect(() =>
      exportActiveSkills({
        registry,
        scopeKey: SCOPE,
        targetDir: target,
        isAuthorized: () => true,
        allowedDirs: [target],
        delivery: "native" as unknown as SkillDelivery,
        now: NOW,
      }),
    ).toThrow(/unknown delivery mode/);
  });
});

describe("export allowlist (SKILL-041)", () => {
  it("allows only the configured directories and their descendants", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-skills-"));
    const allowed = join(dir, "skills");
    expect(isAllowedExportDir(allowed, [allowed])).toBe(true);
    expect(isAllowedExportDir(join(allowed, "nested"), [allowed])).toBe(true);
    // A shared prefix is not containment.
    expect(isAllowedExportDir(join(dir, "skills-evil"), [allowed])).toBe(false);
    expect(isAllowedExportDir(join(dir, "other"), [allowed])).toBe(false);
  });

  it("resolves symlinks before comparing", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-skills-"));
    const real = join(dir, "real");
    mkdirSync(real);
    const link = join(dir, "link");
    symlinkSync(real, link);
    expect(isAllowedExportDir(join(link, "sub"), [real])).toBe(true);
    expect(isAllowedExportDir(join(real, "sub"), [link])).toBe(true);
  });

  it("rejects everything with an empty allowlist", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-skills-"));
    expect(isAllowedExportDir(join(dir, "skills"), [])).toBe(false);
  });

  it("does not let a symlink plus .. escape the allowed directory", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-skills-"));
    const allowed = join(dir, "allowed");
    const outside = join(dir, "outside");
    mkdirSync(allowed);
    mkdirSync(outside);
    symlinkSync(outside, join(allowed, "link"));
    // Raw string: `..` must apply after resolving `link`, like the OS does.
    expect(isAllowedExportDir(`${allowed}/link/../x`, [allowed])).toBe(false);
    expect(isAllowedExportDir(`${allowed}/link/x`, [allowed])).toBe(false);
  });

  it("skips a skill directory that is a symbolic link", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-skills-"));
    const allowed = join(dir, "skills");
    const outside = join(dir, "outside");
    mkdirSync(allowed);
    mkdirSync(outside);
    symlinkSync(outside, join(allowed, "sk_1"));
    const registry = registryWith([{ record: record(), approval: approval() }]);
    const outcome = exportActiveSkills({
      registry,
      scopeKey: SCOPE,
      targetDir: allowed,
      isAuthorized: () => true,
      allowedDirs: [allowed],
      now: NOW,
    });
    expect(outcome.written).toEqual([]);
    expect(outcome.skipped).toEqual([
      expect.objectContaining({
        id: "sk_1",
        reason: expect.stringMatching(/outside the export directory|symbolic link/),
      }),
    ]);
    expect(existsSync(join(outside, SKILL_ENTRY_FILE))).toBe(false);
  });

  it("accepts a sibling whose name merely starts with two dots", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-skills-"));
    const allowed = join(dir, "skills");
    mkdirSync(allowed);
    expect(isAllowedExportDir(join(allowed, "..foo"), [allowed])).toBe(true);
  });

  it("rejects a manifest with a traversal id and never deletes outside", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-skills-"));
    const allowed = join(dir, "skills");
    const victim = join(dir, "victim");
    mkdirSync(allowed);
    mkdirSync(victim);
    writeFileSync(join(victim, SKILL_ENTRY_FILE), "precious");
    writeFileSync(
      join(allowed, SKILL_MANIFEST_FILE),
      JSON.stringify({
        schemaVersion: 1,
        scopeKey: SCOPE,
        generatedAt: NOW,
        entries: [
          {
            id: "../../victim",
            version: 1,
            lineageId: "lin_1",
            contentHash: "a".repeat(64),
            manifestDigest: "b".repeat(64),
            approvalId: "ap_1",
            fileHash: sha256("precious"),
            exportedAt: NOW,
          },
        ],
      }),
    );
    const registry = registryWith([{ record: record(), approval: approval() }]);
    expect(() =>
      exportActiveSkills({
        registry,
        scopeKey: SCOPE,
        targetDir: allowed,
        isAuthorized: () => true,
        allowedDirs: [allowed],
        now: NOW,
      }),
    ).toThrow(/path separators/);
    expect(readFileSync(join(victim, SKILL_ENTRY_FILE), "utf8")).toBe("precious");
  });

  it("refuses to register a skill id that could escape the export directory", () => {
    const registry = new SkillRegistry();
    expect(() => registry.register(record({ id: "../../victim" }), approval())).toThrow(
      /path separators/,
    );
    expect(() => registry.register(record({ id: "a/b" }))).toThrow(/path separators/);
    registry.register(record({ id: "sk_1" }));
    expect(registry.list(SCOPE)).toHaveLength(1);
  });

  it("refuses a symlinked manifest before writing skills", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-skills-"));
    const allowed = join(dir, "skills");
    const outside = join(dir, "outside.json");
    mkdirSync(allowed);
    writeFileSync(outside, "{}");
    symlinkSync(outside, join(allowed, SKILL_MANIFEST_FILE));
    const registry = registryWith([{ record: record(), approval: approval() }]);
    expect(() =>
      exportActiveSkills({
        registry,
        scopeKey: SCOPE,
        targetDir: allowed,
        isAuthorized: () => true,
        allowedDirs: [allowed],
        now: NOW,
      }),
    ).toThrow(/symbolic link/);
    expect(existsSync(join(allowed, "sk_1"))).toBe(false);
    expect(readFileSync(outside, "utf8")).toBe("{}");
  });

  it("refuses an export outside the allowlist before writing", () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-skills-"));
    const allowed = join(dir, "skills");
    const outside = join(dir, "outside");
    const registry = registryWith([{ record: record(), approval: approval() }]);
    expect(() =>
      exportActiveSkills({
        registry,
        scopeKey: SCOPE,
        targetDir: outside,
        isAuthorized: () => true,
        allowedDirs: [allowed],
        now: NOW,
      }),
    ).toThrow(/not one of the configured directories/);
    expect(existsSync(outside)).toBe(false);
  });
});
