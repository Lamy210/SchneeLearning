import { detectLanguage, segmentJapanese, tokenizeWords } from "./text.js";

export interface TranslationRecord {
  lang: "ja" | "en";
  text: string;
  provenance: "human" | "dictionary" | "llm";
  confidence: number;
  createdAt: string;
}

export interface TextSpan {
  /** Offsets in the original string, in UTF-16 code units. */
  start: number;
  end: number;
  lang: "ja" | "en" | "other";
}

/** Language-aware text representation (data-contracts §3, search-engine §4.1). */
export interface TextRecord {
  /** Immutable source text: code, identifiers, paths and diagnostic ids are kept. */
  original: string;
  /** NFKC + case fold for natural language only; code-like tokens keep their form. */
  normalized: string;
  language: "ja" | "en" | "mixed" | "unknown";
  spans: TextSpan[];
  segments: string[];
  translations: TranslationRecord[];
  aliases: string[];
  termRefs: string[];
}

export interface TextRecordOptions {
  translations?: TranslationRecord[];
  aliases?: string[];
  termRefs?: string[];
}

const CODE_FENCE = /```[\s\S]*?```|`[^`\n]*`/g;

/** Tokens that are code, an identifier, a path or a diagnostic id, not prose. */
function isCodeLike(token: string): boolean {
  const core = token.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
  if (core.length === 0) return false;
  return (
    /[\\/]/.test(core) ||
    /_/.test(core) ||
    (/\d/.test(core) && /\p{L}/u.test(core)) ||
    /\p{Ll}\p{Lu}/u.test(core) ||
    /\.(ts|js|json|md|sh|py|sql|yml|yaml)$/i.test(core)
  );
}

function normalizeToken(token: string): string {
  const nfkc = token.normalize("NFKC");
  // Identifiers keep their case; prose is case-folded for matching.
  return isCodeLike(nfkc) ? nfkc : nfkc.toLowerCase();
}

function normalizeProse(value: string): string {
  return value.replace(/\S+/g, normalizeToken);
}

/**
 * Matching form of the text: NFKC and case folding for prose, while fenced
 * code, inline code and identifier-like tokens are left as written (SKL-001
 * text rule: the original is preserved, normalization is a second view).
 */
export function normalizeText(input: string): string {
  const parts: string[] = [];
  let last = 0;
  for (const match of input.matchAll(CODE_FENCE)) {
    const index = match.index ?? 0;
    parts.push(normalizeProse(input.slice(last, index)));
    parts.push(match[0]);
    last = index + match[0].length;
  }
  parts.push(normalizeProse(input.slice(last)));
  return parts.join("");
}

function classifyChar(char: string): "ja" | "en" | "other" {
  if (/\p{Script=Han}|\p{Script=Hiragana}|\p{Script=Katakana}/u.test(char)) return "ja";
  if (/\p{Letter}/u.test(char)) return "en";
  return "other";
}

/**
 * Language spans over the original text (UTF-16 offsets). Punctuation and
 * whitespace extend the preceding span so mixed text is not shredded.
 */
export function textSpans(input: string): TextSpan[] {
  const spans: TextSpan[] = [];
  let start = 0;
  let lang: TextSpan["lang"] | undefined;
  let offset = 0;
  for (const char of input) {
    const classified = classifyChar(char);
    const next = classified === "other" && lang !== undefined ? lang : classified;
    if (lang === undefined) {
      lang = next;
      start = offset;
    } else if (next !== lang) {
      spans.push({ start, end: offset, lang });
      lang = next;
      start = offset;
    }
    offset += char.length;
  }
  if (lang !== undefined) spans.push({ start, end: offset, lang });
  return spans;
}

function uniqueSortedByAppearance(values: readonly string[]): string[] {
  return [...new Set(values.filter((value) => value.length > 0))];
}

/** Builds the TextRecord of an input, keeping the original untouched. */
export function textRecord(input: string, options: TextRecordOptions = {}): TextRecord {
  const language = detectLanguage(input);
  const segments =
    language === "en"
      ? tokenizeWords(input)
      : language === "ja"
        ? segmentJapanese(input)
        : [...segmentJapanese(input), ...tokenizeWords(input)];
  return {
    original: input,
    normalized: normalizeText(input),
    language,
    spans: textSpans(input),
    segments: uniqueSortedByAppearance(segments),
    translations: options.translations ?? [],
    aliases: options.aliases ?? [],
    termRefs: options.termRefs ?? [],
  };
}
