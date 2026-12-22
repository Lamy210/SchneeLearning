import { z } from "zod";

export const SKILL_MD_FILE = "SKILL.md";

/**
 * Agent Skills name constraints: 1-64 lowercase letters, digits or single
 * hyphens, no leading/trailing hyphen and no consecutive hyphens. Directory
 * name matching applies only to the export layout (SKL-001).
 */
export const skillNameSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(
    /^[a-z0-9]+(-[a-z0-9]+)*$/,
    "name must be 1-64 lowercase letters, digits or single hyphens (no leading, trailing or double hyphen)",
  );

/** The only fields allowed in SKILL.md; SchneeLearning metadata lives in the sidecar. */
export const skillFrontmatterSchema = z.strictObject({
  name: skillNameSchema,
  description: z.string().min(1).max(1024),
  license: z.string().max(256).optional(),
  compatibility: z.string().max(256).optional(),
  metadata: z.record(z.string(), z.string()).optional(),
  "allowed-tools": z.union([z.string(), z.array(z.string())]).optional(),
});

export type SkillFrontmatter = z.infer<typeof skillFrontmatterSchema>;

export interface ParsedSkillMd {
  frontmatter: SkillFrontmatter;
  body: string;
}

function splitFrontmatter(content: string): { lines: string[]; body: string } {
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  if (lines[0]?.trim() !== "---") {
    throw new Error("SKILL.md must start with YAML frontmatter (---)");
  }
  const end = lines.findIndex((line, index) => index > 0 && line.trim() === "---");
  if (end < 0) throw new Error("SKILL.md frontmatter is not closed with ---");
  const bodyLines = lines.slice(end + 1);
  const body = bodyLines.join("\n").replace(/^\n/, "");
  return { lines: lines.slice(1, end), body };
}

function stripComment(value: string): string {
  return value.replace(/\s+#.*$/, "");
}

function parseScalar(raw: string): string {
  const trimmed = raw.trim();
  // Quotes are honoured before comments: a "#" inside a quoted string is content.
  const doubleQuoted = /^"(?:[^"\\]|\\.)*"/.exec(trimmed);
  if (doubleQuoted) {
    try {
      const parsed = JSON.parse(doubleQuoted[0]) as unknown;
      if (typeof parsed !== "string") throw new Error("not a string");
      return parsed;
    } catch {
      throw new Error(`invalid double-quoted value: ${doubleQuoted[0]}`);
    }
  }
  const singleQuoted = /^'(?:[^']|'')*'/.exec(trimmed);
  if (singleQuoted) return singleQuoted[0].slice(1, -1).replace(/''/g, "'");
  const value = stripComment(trimmed).trim();
  if (value.startsWith('"') || value.startsWith("'")) {
    throw new Error(`unterminated quoted value: ${value}`);
  }
  if (/^[[\]{}&*!>]/.test(value)) {
    throw new Error(`unsupported YAML value in SKILL.md frontmatter: ${value}`);
  }
  return value;
}

function parseBlockScalar(
  lines: readonly string[],
  start: number,
  indicator: string,
): { value: string; next: number } {
  const collected: string[] = [];
  let index = start;
  while (index < lines.length) {
    const raw = lines[index] ?? "";
    if (raw.trim() === "") {
      collected.push("");
      index += 1;
      continue;
    }
    if (!/^\s+/.test(raw)) break;
    collected.push(raw.replace(/^\s+/, ""));
    index += 1;
  }
  // Trailing blank lines belong to the chomping, not the content.
  while (collected.length > 0 && collected.at(-1) === "") collected.pop();
  const folded = indicator.startsWith(">");
  const value = folded
    ? collected.reduce((text, line) => {
        if (line === "") return `${text}\n`;
        return text === "" || text.endsWith("\n") ? `${text}${line}` : `${text} ${line}`;
      }, "")
    : collected.join("\n");
  return { value: indicator.endsWith("-") ? value : `${value}\n`, next: index };
}

/**
 * Parses the standard frontmatter of a SKILL.md and returns the body. Only the
 * Agent Skills fields are accepted (strict schema), values use a deliberately
 * small YAML subset (plain/quoted scalars, block scalars, a metadata mapping and
 * an allowed-tools list) and anything else fails closed with a clear error.
 */
export function parseSkillMd(content: string): ParsedSkillMd {
  const { lines, body } = splitFrontmatter(content);
  const frontmatter: Record<string, unknown> = {};
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    if (line.trim() === "" || line.trim().startsWith("#")) continue;
    const match = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line);
    if (!match) throw new Error(`unsupported frontmatter line: ${line}`);
    const key = match[1] as string;
    const rest = match[2] ?? "";
    if (key === "metadata") {
      if (rest.trim() !== "") throw new Error("metadata must be a block mapping");
      const map: Record<string, string> = {};
      while (index + 1 < lines.length && /^\s+\S/.test(lines[index + 1] ?? "")) {
        index += 1;
        const item = /^\s+([A-Za-z0-9_-]+)\s*:\s*(.+)$/.exec(lines[index] ?? "");
        if (!item) throw new Error(`unsupported metadata line: ${lines[index]}`);
        map[item[1] as string] = parseScalar(item[2] ?? "");
      }
      frontmatter[key] = map;
      continue;
    }
    if (key === "allowed-tools" && rest.trim() === "") {
      const list: string[] = [];
      while (index + 1 < lines.length && /^\s+-\s+/.test(lines[index + 1] ?? "")) {
        index += 1;
        list.push(parseScalar((lines[index] ?? "").replace(/^\s+-\s+/, "")));
      }
      frontmatter[key] = list;
      continue;
    }
    if (/^[|>][+-]?$/.test(rest.trim())) {
      const block = parseBlockScalar(lines, index + 1, rest.trim());
      index = block.next - 1;
      frontmatter[key] = block.value;
      continue;
    }
    frontmatter[key] = parseScalar(rest);
  }

  const parsed = skillFrontmatterSchema.safeParse(frontmatter);
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
      .join("; ");
    throw new Error(`invalid SKILL.md frontmatter: ${detail}`);
  }
  return { frontmatter: parsed.data, body };
}

function quote(value: string): string {
  return /^[A-Za-z0-9][A-Za-z0-9 .,()_/-]*$/.test(value) &&
    !value.endsWith(" ") &&
    !value.includes(": ") &&
    !value.includes(" #")
    ? value
    : JSON.stringify(value);
}

/** Renders a canonical SKILL.md: standard fields only, stable order. */
export function renderSkillMd(frontmatter: SkillFrontmatter, body: string): string {
  const parsed = skillFrontmatterSchema.parse(frontmatter);
  const lines = ["---", `name: ${parsed.name}`, `description: ${quote(parsed.description)}`];
  if (parsed.license !== undefined) lines.push(`license: ${quote(parsed.license)}`);
  if (parsed.compatibility !== undefined) {
    lines.push(`compatibility: ${quote(parsed.compatibility)}`);
  }
  const metadata = Object.entries(parsed.metadata ?? {}).sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  if (metadata.length > 0) {
    lines.push("metadata:");
    for (const [key, value] of metadata) lines.push(`  ${key}: ${quote(value)}`);
  }
  if (parsed["allowed-tools"] !== undefined) {
    if (typeof parsed["allowed-tools"] === "string") {
      lines.push(`allowed-tools: ${quote(parsed["allowed-tools"])}`);
    } else {
      lines.push("allowed-tools:");
      for (const tool of parsed["allowed-tools"]) lines.push(`  - ${quote(tool)}`);
    }
  }
  lines.push("---", "");
  return `${lines.join("\n")}\n${body}`;
}
