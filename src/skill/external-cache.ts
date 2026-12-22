import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { sha256 } from "../shared/hash.js";
import type { ExternalSkillProvenance, InstalledExternalSkill } from "./external-catalog.js";
import { analyzeSkillContent } from "./static-analysis.js";

export const PROVENANCE_FILE = "provenance.json";
export const SKILL_FILE = "SKILL.md";

export interface CachedExternalSkill extends InstalledExternalSkill {
  directory: string;
}

function assertSegment(value: string): void {
  if (
    value.length === 0 ||
    value === "." ||
    value === ".." ||
    value.includes("/") ||
    value.includes("\\")
  ) {
    throw new Error(`unsafe cache segment: ${value}`);
  }
}

/**
 * Directory-backed cache of imported skills (REG-005). Listing and reading
 * never touch the network; the content hash is re-verified on every read, so a
 * tampered file is refused instead of used.
 */
export class ExternalSkillCache {
  constructor(private readonly directory: string) {}

  save(skill: InstalledExternalSkill): string {
    assertSegment(skill.name);
    assertSegment(skill.provenance.version);
    const target = join(this.directory, skill.name, skill.provenance.version);
    mkdirSync(target, { recursive: true, mode: 0o700 });
    const contentPath = join(target, SKILL_FILE);
    const contentTmp = `${contentPath}.tmp`;
    writeFileSync(contentTmp, skill.content, { mode: 0o600 });
    renameSync(contentTmp, contentPath);
    const provenancePath = join(target, PROVENANCE_FILE);
    const provenanceTmp = `${provenancePath}.tmp`;
    writeFileSync(provenanceTmp, `${JSON.stringify(skill.provenance, null, 2)}\n`, {
      mode: 0o600,
    });
    renameSync(provenanceTmp, provenancePath);
    return target;
  }

  private read(name: string, version: string): CachedExternalSkill {
    assertSegment(name);
    assertSegment(version);
    const directory = join(this.directory, name, version);
    const content = readFileSync(join(directory, SKILL_FILE), "utf8");
    const provenance = JSON.parse(
      readFileSync(join(directory, PROVENANCE_FILE), "utf8"),
    ) as ExternalSkillProvenance;
    if (sha256(content) !== provenance.contentHash) {
      throw new Error(`cached skill ${name}@${version} failed its hash check`);
    }
    return {
      name,
      status: "quarantined",
      executable: false,
      content,
      analysis: analyzeSkillContent(content),
      provenance,
      directory,
    };
  }

  get(name: string): CachedExternalSkill | undefined {
    const root = join(this.directory, name);
    if (!existsSync(root)) return undefined;
    const versions = readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
    const latest = versions.at(-1);
    return latest ? this.read(name, latest) : undefined;
  }

  list(): CachedExternalSkill[] {
    if (!existsSync(this.directory)) return [];
    const skills: CachedExternalSkill[] = [];
    for (const name of readdirSync(this.directory, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort()) {
      const skill = this.get(name);
      if (skill) skills.push(skill);
    }
    return skills;
  }
}
