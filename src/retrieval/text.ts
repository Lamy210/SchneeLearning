const CODE_FENCE = /```[\s\S]*?```/g;

/** NFKC + lowercase, for matching only. The original is always kept elsewhere. */
export function normalizeForMatching(input: string): string {
  return input.normalize("NFKC").toLowerCase();
}

export function stripCodeFences(input: string): string {
  return input.replace(CODE_FENCE, " ");
}

export function detectLanguage(input: string): "ja" | "en" | "mixed" | "unknown" {
  const hasJa = /[\u3040-\u30ff\u4e00-\u9fff]/.test(input);
  const hasEn = /[A-Za-z]/.test(input);
  if (hasJa && hasEn) return "mixed";
  if (hasJa) return "ja";
  if (hasEn) return "en";
  return "unknown";
}

let cachedSegmenter: Intl.Segmenter | undefined | null = null;

function japaneseSegmenter(): Intl.Segmenter | undefined {
  if (cachedSegmenter === null) {
    const Segmenter = Intl.Segmenter;
    cachedSegmenter =
      typeof Segmenter === "function" ? new Segmenter("ja", { granularity: "word" }) : undefined;
  }
  return cachedSegmenter;
}

/** Word-like Japanese segments; falls back to bigrams of non-space runs. */
export function segmentJapanese(input: string): string[] {
  const text = normalizeForMatching(stripCodeFences(input));
  const segmenter = japaneseSegmenter();
  if (segmenter) {
    return [...segmenter.segment(text)]
      .filter((part) => part.isWordLike)
      .map((part) => part.segment);
  }
  const out: string[] = [];
  for (const run of text.split(/\s+/).filter(Boolean)) {
    const chars = [...run];
    if (chars.length === 1) out.push(run);
    for (let i = 0; i + 1 < chars.length; i++) out.push(chars.slice(i, i + 2).join(""));
  }
  return out;
}

/** English-ish tokens with case preserved (so CamelCase can be split later). */
export function tokenizeWords(input: string): string[] {
  return stripCodeFences(input).match(/[\p{L}\p{N}_]+/gu) ?? [];
}

/** `parseHTTPResponse` -> ["parse", "HTTP", "Response"]; keeps original outside. */
export function splitIdentifier(token: string): string[] {
  const parts = token.split(/[_\-.\\/]+/).filter(Boolean);
  const out: string[] = [];
  for (const part of parts) {
    const camel = part.match(/[A-Z]?[a-z]+|[A-Z]+(?![a-z])|\d+/g);
    out.push(...(camel ?? [part]));
  }
  return out;
}

/** Tokens for indexing/searching: original words, lowercase forms, and CamelCase parts. */
export function analyze(input: string): string[] {
  const words = tokenizeWords(input);
  const out = new Set<string>();
  for (const word of words) {
    out.add(word);
    out.add(word.toLowerCase());
    for (const part of splitIdentifier(word)) {
      out.add(part);
      out.add(part.toLowerCase());
    }
  }
  return [...out];
}

export function escapeFtsToken(token: string): string {
  return `"${token.replaceAll('"', '""')}"`;
}
