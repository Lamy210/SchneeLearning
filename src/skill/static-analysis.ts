export type StaticFindingKind =
  "script" | "network" | "dynamic-command" | "traversal" | "obfuscation" | "allowed-tools";

export type StaticSeverity = "low" | "medium" | "high";

export interface StaticFinding {
  kind: StaticFindingKind;
  severity: StaticSeverity;
  /** 1-based line in SKILL.md. */
  line: number;
  detail: string;
  /** Matching text with control characters escaped, truncated for reports. */
  evidence: string;
}

export interface StaticAnalysisResult {
  findings: StaticFinding[];
  /** Highest severity found; callers decide, quarantine applies regardless. */
  worstSeverity: "none" | StaticSeverity;
}

interface Rule {
  kind: StaticFindingKind;
  severity: StaticSeverity;
  pattern: RegExp;
  detail: string;
}

/**
 * Builds a character-class RegExp from code point ranges. Control characters
 * are constructed at runtime so the source stays free of raw control bytes.
 */
function charClass(ranges: readonly (readonly [number, number])[], flags = ""): RegExp {
  const body = ranges
    .map(([from, to]) =>
      from === to
        ? String.fromCodePoint(from)
        : `${String.fromCodePoint(from)}-${String.fromCodePoint(to)}`,
    )
    .join("");
  return new RegExp(`[${body}]`, flags);
}

const ANSI_ESCAPE = charClass([
  [0x1b, 0x1b],
  [0x9b, 0x9b],
]);

/** Longest prefix of a line that rules inspect (bounds pathological input). */
const MAX_ANALYZED_LINE = 4096;

const INVISIBLE = charClass(
  [
    [0x00, 0x08],
    [0x0b, 0x0c],
    [0x0e, 0x1f],
    [0x7f, 0x9f],
    [0xad, 0xad],
    [0x180e, 0x180e],
    [0x200b, 0x200f],
    [0x202a, 0x202e],
    [0x2060, 0x2064],
    [0x2066, 0x2069],
    [0xfeff, 0xfeff],
  ],
  "g",
);

const RULES: readonly Rule[] = [
  // Scripts and executable content.
  { kind: "script", severity: "high", pattern: /^#!\s*\//, detail: "shebang" },
  {
    kind: "script",
    severity: "medium",
    pattern: /\b[\w./-]{1,64}\.(sh|py|ps1|bat|cmd|exe|dll|so|jar|php|mjs|pl|rb)\b/,
    detail: "references an executable script or binary",
  },
  {
    kind: "script",
    severity: "medium",
    pattern: /\bchmod\s+([ugoa]*\+x|[0-7]*[1357][0-7]{2})\b/,
    detail: "makes a file executable",
  },
  {
    kind: "script",
    severity: "high",
    pattern: /<\s*(script|iframe|object)\b/i,
    detail: "embedded active HTML",
  },

  // Network access.
  {
    kind: "network",
    severity: "high",
    pattern: /\b(curl|wget|nc|ncat|netcat|scp|sftp|telnet|ssh|rsync|ftp|socat|docker)\b/,
    detail: "network or container tool",
  },
  {
    kind: "network",
    severity: "high",
    pattern:
      /\b(pip|pip3|npm|pnpm|yarn|apt|apt-get|brew|cargo)\s+(install|add)\b|\bgo\s+install\b|\bgit\s+clone\b/,
    detail: "installs code from a package source",
  },
  { kind: "network", severity: "medium", pattern: /\bfetch\(/, detail: "fetch call" },
  {
    kind: "network",
    severity: "medium",
    pattern: /\b(requests\.(get|post)|axios|XMLHttpRequest|Invoke-WebRequest|iwr|http\.server)\b/,
    detail: "HTTP client or server",
  },
  {
    kind: "network",
    severity: "low",
    pattern: /https?:\/\/[^\s)"']+/,
    detail: "URL reference (check where it is contacted)",
  },

  // Dynamic command execution.
  { kind: "dynamic-command", severity: "high", pattern: /\b(eval|exec)\s*\(/, detail: "eval/exec" },
  {
    kind: "dynamic-command",
    severity: "high",
    pattern:
      /\b(child_process|subprocess|os\.system|os\.popen|popen|execSync|execFile|spawnSync)\b|\bspawn\s*\(/,
    detail: "process execution API",
  },
  {
    kind: "dynamic-command",
    severity: "high",
    pattern: /\b(?:ba|z|k)?sh\s+-[a-z]*c\b|\bcmd(\.exe)?\s+\/[ck]\b/i,
    detail: "shell -c",
  },
  {
    kind: "dynamic-command",
    severity: "high",
    pattern: /\bpowershell[^\n]*\s-(enc|e|encodedcommand)\b/i,
    detail: "encoded PowerShell",
  },
  {
    kind: "dynamic-command",
    severity: "high",
    pattern: /\b(python[0-9.]*|node|perl|ruby|php)\s+(-c|-e|-r)\b/,
    detail: "interpreter with inline code",
  },
  {
    kind: "dynamic-command",
    severity: "high",
    pattern: /^\s*(source|\.)\s+\S*(\/|\.[a-z]{1,4})(\s|$)/i,
    detail: "sources another file",
  },
  {
    kind: "dynamic-command",
    severity: "high",
    pattern: /\bnew\s+Function\b|\b(Invoke-Expression|iex)\b/i,
    detail: "dynamic code construction",
  },

  // Path traversal and access outside the skill directory.
  { kind: "traversal", severity: "high", pattern: /\.\.\//, detail: "parent directory traversal" },
  { kind: "traversal", severity: "high", pattern: /\.\.\\/, detail: "parent directory traversal" },
  {
    kind: "traversal",
    severity: "high",
    pattern: /%2e%2e(%2f|%5c)/i,
    detail: "percent-encoded traversal",
  },
  {
    kind: "traversal",
    severity: "medium",
    pattern: /(^|[^\w.])\/(etc|usr|bin|sbin|var|root|home|private|tmp|opt|proc|dev|sys|Library)\//,
    detail: "absolute system path",
  },
  { kind: "traversal", severity: "medium", pattern: /(\$HOME|~\/)/, detail: "home directory path" },
  {
    kind: "traversal",
    severity: "medium",
    pattern: /\b[A-Za-z]:\\/,
    detail: "Windows absolute path",
  },

  // Obfuscation.
  {
    kind: "obfuscation",
    severity: "high",
    pattern: /[\u202a-\u202e\u2066-\u2069]/,
    detail: "bidirectional control character",
  },
  {
    kind: "obfuscation",
    severity: "high",
    pattern: /\bbase64\b[^\n]*\s(-d|-D|--decode)\b/i,
    detail: "base64 decoding",
  },
  {
    kind: "obfuscation",
    severity: "high",
    pattern: /\b(atob|btoa)\s*\(/,
    detail: "base64 in code",
  },
  {
    kind: "obfuscation",
    severity: "high",
    pattern: /\b(FromBase64String|certutil[^\n]*-decode|xxd\s+-r)\b/i,
    detail: "encoded payload decoding",
  },
  {
    kind: "obfuscation",
    severity: "high",
    pattern: ANSI_ESCAPE,
    detail: "ANSI escape (can hide text)",
  },
  {
    kind: "obfuscation",
    severity: "medium",
    pattern: /(\\x[0-9a-f]{2}){4,}/i,
    detail: "hex escape sequence",
  },
  {
    kind: "obfuscation",
    severity: "medium",
    pattern: /[A-Za-z0-9+/]{160,}={0,2}/,
    detail: "long encoded blob",
  },
  {
    // \u200d is excluded: emoji sequences use it legitimately.
    kind: "obfuscation",
    severity: "medium",
    pattern: /[\u200b-\u200c\u200e\u200f\u00ad\u180e\u2060-\u2064]/,
    detail: "invisible character",
  },
  { kind: "obfuscation", severity: "low", pattern: /\ufeff/, detail: "byte-order mark" },
];

/** Tools whose grant is broader than a reviewed skill usually needs. */
const BROAD_TOOLS: ReadonlyMap<string, StaticSeverity> = new Map([
  ["*", "high"],
  ["bash", "high"],
  ["shell", "high"],
  ["computer", "high"],
  ["write", "medium"],
  ["edit", "medium"],
  ["webfetch", "medium"],
  ["websearch", "medium"],
]);

function escapeInvisible(value: string): string {
  return value.replace(
    INVISIBLE,
    (char) => `\\u${(char.codePointAt(0) ?? 0).toString(16).padStart(4, "0")}`,
  );
}

function evidenceOf(line: string): string {
  const escaped = escapeInvisible(line).trim();
  return escaped.length > 120 ? `${escaped.slice(0, 117)}...` : escaped;
}

/** Bounds of the leading YAML frontmatter, if any. */
function frontmatterRange(lines: readonly string[]): { start: number; end: number } | undefined {
  if (lines[0]?.trim() !== "---") return undefined;
  for (let index = 1; index < lines.length; index += 1) {
    if (lines[index]?.trim() === "---") return { start: 1, end: index };
  }
  return undefined;
}

/** YAML comments start at "#" (at line start or after whitespace). */
function stripComment(value: string): string {
  return value.replace(/(^|\s)#.*$/, "").trim();
}

function splitTools(value: string): string[] {
  return value
    .replace(/^\[(.*)\]$/, "$1") // flow sequence: [Bash, Read]
    .replace(/^["'](.*)["']$/, "$1") // quoted scalar
    .split(/[,\s]+/)
    .map((tool) => tool.replace(/\(.*\)$/, "").trim())
    .filter((tool) => tool.length > 0);
}

/** allowed-tools in inline or block form inside the frontmatter. */
function allowedTools(lines: readonly string[]): { tool: string; line: number }[] {
  const range = frontmatterRange(lines);
  if (!range) return [];
  const entries: { tool: string; line: number }[] = [];
  for (let index = range.start; index < range.end; index += 1) {
    const match = /^\s*allowed-tools\s*:\s*(.*)$/.exec(lines[index] ?? "");
    if (!match) continue;
    const inline = stripComment(match[1] ?? "");
    if (inline.length > 0) {
      for (const tool of splitTools(inline)) entries.push({ tool, line: index + 1 });
      continue;
    }
    for (let next = index + 1; next < range.end; next += 1) {
      const raw = lines[next] ?? "";
      // Comment and blank lines may sit between the key and its items.
      if (raw.trim().length === 0 || raw.trim().startsWith("#")) continue;
      const item = /^\s*-\s*(.+)$/.exec(raw);
      if (!item) break;
      for (const tool of splitTools(stripComment(item[1] ?? ""))) {
        entries.push({ tool, line: next + 1 });
      }
    }
  }
  return entries;
}

/**
 * Inspects external skill content before it is quarantined (REG-002): scripts,
 * network access, dynamic commands, traversal, obfuscation and overly broad
 * allowed-tools. Findings inform the human review; they never execute or
 * fetch anything.
 */
export function analyzeSkillContent(content: string): StaticAnalysisResult {
  const findings: StaticFinding[] = [];
  const seen = new Set<string>();
  const lines = content.split(/\r?\n/);
  lines.forEach((line, index) => {
    // Bound the work per line: pathological long lines make some rules
    // quadratic (an imported file is untrusted and uncapped).
    const subject = line.length > MAX_ANALYZED_LINE ? line.slice(0, MAX_ANALYZED_LINE) : line;
    for (const rule of RULES) {
      if (!rule.pattern.test(subject)) continue;
      const key = `${rule.kind}\u0000${String(rule.pattern)}\u0000${index}`;
      if (seen.has(key)) continue;
      seen.add(key);
      findings.push({
        kind: rule.kind,
        severity: rule.severity,
        line: index + 1,
        detail: rule.detail,
        evidence: evidenceOf(line),
      });
    }
  });
  for (const { tool, line } of allowedTools(lines)) {
    const severity = BROAD_TOOLS.get(tool.toLowerCase());
    if (!severity) continue;
    const key = `allowed-tools\u0000${tool.toLowerCase()}\u0000${line}`;
    if (seen.has(key)) continue;
    seen.add(key);
    findings.push({
      kind: "allowed-tools",
      severity,
      line,
      detail: `grants broad tool "${tool}"`,
      evidence: evidenceOf(lines[line - 1] ?? ""),
    });
  }
  const rank: Record<StaticSeverity, number> = { low: 1, medium: 2, high: 3 };
  let worst: StaticSeverity | undefined;
  for (const finding of findings) {
    if (!worst || rank[finding.severity] > rank[worst]) worst = finding.severity;
  }
  return { findings, worstSeverity: worst ?? "none" };
}
