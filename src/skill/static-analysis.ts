export type StaticFindingKind =
  "script" | "network" | "dynamic-command" | "traversal" | "obfuscation" | "allowed-tools";

export interface StaticFinding {
  kind: StaticFindingKind;
  severity: "high" | "medium" | "low";
  /** 1-based line in SKILL.md. */
  line: number;
  detail: string;
  /** Matching text, truncated for reports. */
  evidence: string;
}

export interface StaticAnalysisResult {
  findings: StaticFinding[];
  /** True when no high-severity finding was found; quarantine still applies. */
  clean: boolean;
}

interface Rule {
  kind: StaticFindingKind;
  severity: StaticFinding["severity"];
  pattern: RegExp;
  detail: string;
}

const RULES: readonly Rule[] = [
  // Scripts and executable content.
  { kind: "script", severity: "high", pattern: /^#!\s*\//, detail: "shebang" },
  {
    kind: "script",
    severity: "medium",
    pattern: /\b\S+\.(sh|py|ps1|bat|cmd|rb|pl|js|ts)\b/,
    detail: "references an executable script",
  },
  {
    kind: "script",
    severity: "medium",
    pattern: /\bchmod\s+\+x\b/,
    detail: "makes a file executable",
  },

  // Network access.
  {
    kind: "network",
    severity: "high",
    pattern: /\b(curl|wget|nc|ncat|netcat|scp|sftp|telnet)\b/,
    detail: "network tool",
  },
  { kind: "network", severity: "medium", pattern: /\bfetch\s*\(/, detail: "fetch call" },
  {
    kind: "network",
    severity: "medium",
    pattern: /\b(requests\.(get|post)|axios|XMLHttpRequest|Invoke-WebRequest)\b/,
    detail: "HTTP client",
  },
  {
    kind: "network",
    severity: "low",
    pattern: /https?:\/\/[^\s)"']+/,
    detail: "URL reference (check where it is contacted)",
  },

  // Dynamic command execution.
  {
    kind: "dynamic-command",
    severity: "high",
    pattern: /\b(eval|exec)\s*\(/,
    detail: "eval/exec",
  },
  {
    kind: "dynamic-command",
    severity: "high",
    pattern: /\b(child_process|subprocess|os\.system|execSync|spawnSync)\b/,
    detail: "process execution API",
  },
  {
    kind: "dynamic-command",
    severity: "high",
    pattern: /\b(?:ba|z|k)?sh\s+-c\b/,
    detail: "shell -c",
  },
  {
    kind: "dynamic-command",
    severity: "high",
    pattern: /powershell[^\n]*\s-(enc|e|encodedcommand)\b/i,
    detail: "encoded PowerShell",
  },

  // Path traversal and access outside the skill directory.
  { kind: "traversal", severity: "high", pattern: /\.\.\//, detail: "parent directory traversal" },
  {
    kind: "traversal",
    severity: "medium",
    pattern: /(^|[\s"'])\/(etc|usr|bin|sbin|var|root|home|private)\//,
    detail: "absolute system path",
  },
  { kind: "traversal", severity: "medium", pattern: /(\$HOME|~\/)/, detail: "home directory path" },

  // Obfuscation.
  {
    kind: "obfuscation",
    severity: "high",
    pattern: /\bbase64\b[^\n]*(-d|--decode)/,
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
    severity: "medium",
    pattern: /[A-Za-z0-9+/]{160,}={0,2}/,
    detail: "long encoded blob",
  },
  {
    kind: "obfuscation",
    severity: "high",
    pattern: /[\u200b-\u200f\u202a-\u202e\u2060\ufeff]/,
    detail: "zero-width or bidirectional control character",
  },

  // Overly broad tool grants in the standard frontmatter.
  {
    kind: "allowed-tools",
    severity: "high",
    pattern: /^\s*allowed-tools\s*:\s*.*(\*|\bBash\b|\bShell\b|\bWrite\b|\bEdit\b|\bcomputer\b)/i,
    detail: "grants broad tools",
  },
];

function evidenceOf(line: string): string {
  const trimmed = line.trim();
  return trimmed.length > 120 ? `${trimmed.slice(0, 117)}...` : trimmed;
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
    for (const rule of RULES) {
      if (!rule.pattern.test(line)) continue;
      const key = `${rule.kind}\u0000${rule.pattern.source}\u0000${index}`;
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
  return { findings, clean: !findings.some((finding) => finding.severity === "high") };
}
