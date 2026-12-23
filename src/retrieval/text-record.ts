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

// Fenced blocks may be unclosed (they run to EOF) and may use tildes.
const CODE_FENCE = /```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]*`/g;

/** Tokens that are code, an identifier, a path or a diagnostic id, not prose. */
function isCodeLike(token: string): boolean {
  const core = token.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
  if (core.length === 0) return false;
  return (
    /[\\/]/.test(core) ||
    /_/.test(core) ||
    (/\d/.test(core) && /\p{L}/u.test(core)) ||
    /\p{Ll}\p{Lu}/u.test(core) ||
    /\p{L}\.\p{L}/u.test(core) ||
    /\p{Lu}{2,}\p{Lu}\p{Ll}/u.test(core) ||
    /\.(ts|js|json|md|sh|py|sql|yml|yaml)$/i.test(core)
  );
}

function normalizeProse(value: string): string {
  // NFKC covers the whole slice (full-width spaces included); identifiers keep
  // their case, prose is case-folded for matching.
  return value
    .normalize("NFKC")
    .replace(/\S+/g, (token) => (isCodeLike(token) ? token : token.toLowerCase()));
}

/**
 * Matching form of the text: NFKC and case folding for prose, while fenced
 * code, inline code and identifier-like tokens are left as written (SKL-001
 * text rule: the original is preserved, normalization is a second view).
 *
 * Unlike `normalizeForMatching` (the FTS input, which lowercases everything
 * including code), this keeps code-like tokens intact; use it when the
 * original must remain addressable.
 */
export function normalizeText(input: string): string {
  const parts: string[] = [];
  let last = 0;
  for (const match of input.matchAll(CODE_FENCE)) {
    const index = match.index ?? 0;
    parts.push(normalizeProse(input.slice(last, index)));
    // Code is kept byte-for-byte: NFKC could rewrite identifiers. A full-width
    // identifier inside a fence then does not match its ASCII form in this
    // view; the exact arm uses the original.
    parts.push(match[0]);
    last = index + match[0].length;
  }
  parts.push(normalizeProse(input.slice(last)));
  return parts.join("");
}

const JAPANESE_CHAR = /\p{Script=Han}|\p{Script=Hiragana}|\p{Script=Katakana}/u;
const LATIN_CHAR = /\p{Script=Latin}/u;

function classifyChar(char: string): "ja" | "en" | "other" {
  if (JAPANESE_CHAR.test(char)) return "ja";
  // Only Latin letters are English: the long-vowel mark ー and other scripts
  // (Hangul, Greek, Cyrillic) are "other" and extend the previous span.
  if (LATIN_CHAR.test(char)) return "en";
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

/** First occurrence wins, order is kept (Japanese segments first, then English tokens). */
function uniqueInOrder(values: readonly string[]): string[] {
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
    segments: uniqueInOrder(segments),
    translations: (options.translations ?? []).map((entry) => ({ ...entry })),
    aliases: [...(options.aliases ?? [])],
    termRefs: [...(options.termRefs ?? [])],
  };
}
