import { detectLanguage, normalizeForMatching, tokenizeWords } from "./text.js";

export const QUERY_CLASSES = [
  "empty",
  "identifier",
  "error-code",
  "path",
  "natural",
  "mixed",
] as const;

export type QueryClass = (typeof QUERY_CLASSES)[number];

export interface QueryPlan {
  raw: string;
  normalized: string;
  klass: QueryClass;
  language: "ja" | "en" | "mixed" | "unknown";
  tokens: string[];
  exactTerms: string[];
  quoted: string[];
}

const ERROR_CODE = /^(?:[A-Z][A-Z0-9]*[_-]?\d{2,}|TS\d+|SQLITE_[A-Z_]+|E[A-Z]{2,})$/;

/** Tokens with structure (digits, separators, camel case, all caps) are worth exact matching. */
export function isExactTerm(token: string): boolean {
  return /[_\d/]/.test(token) || /[a-z][A-Z]/.test(token) || /^[A-Z]{2,}$/.test(token);
}
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;
const PATH = /^(?:\.{0,2}\/)?(?:[\w.-]+\/)+[\w.-]+$/;

export function classifyQuery(raw: string): QueryClass {
  const text = raw.trim();
  if (text.length === 0) return "empty";
  if (detectLanguage(text) === "mixed") return "mixed";
  if (PATH.test(text)) return "path";
  const words = tokenizeWords(text);
  if (words.length === 1) {
    const token = words[0] ?? "";
    if (ERROR_CODE.test(token)) return "error-code";
    if (IDENTIFIER.test(token)) return "identifier";
  }
  return "natural";
}

export function planQuery(raw: string): QueryPlan {
  const normalized = normalizeForMatching(raw);
  const quoted = [...raw.matchAll(/"([^"]+)"/g)].map((match) => match[1] ?? "").filter(Boolean);
  const tokens = tokenizeWords(raw);
  const exactTerms = new Set<string>();
  for (const token of tokens) {
    if (isExactTerm(token) || ERROR_CODE.test(token) || token.includes("/")) {
      exactTerms.add(token);
      exactTerms.add(token.toLowerCase());
    }
  }
  for (const phrase of quoted) exactTerms.add(phrase);
  return {
    raw,
    normalized,
    klass: classifyQuery(raw),
    language: detectLanguage(raw),
    tokens,
    exactTerms: [...exactTerms],
    quoted,
  };
}
