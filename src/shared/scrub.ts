const PATTERNS: readonly { name: string; pattern: RegExp; replacement: string }[] = [
  {
    name: "bearer-token",
    pattern: /(bearer\s+)[A-Za-z0-9._~+/=-]{6,}/gi,
    replacement: "$1<redacted>",
  },
  {
    name: "known-prefix",
    pattern: /\b(?:sk|gh[pousr]|xox[abp])[-_][A-Za-z0-9_-]{8,}/g,
    replacement: "<redacted>",
  },
  {
    name: "assignment",
    pattern:
      /((?:api[_-]?key|access[_-]?token|token|password|secret|authorization)\s*[=:]\s*)["']?[^\s"',;]+/gi,
    replacement: "$1<redacted>",
  },
];

/**
 * Removes common credential shapes before anything is persisted. This is the
 * first defense layer at the adapter boundary; it never reads credential
 * files (CLNT-004, CLNT-008).
 */
export function scrubSecrets(text: string): string {
  return PATTERNS.reduce((value, entry) => value.replace(entry.pattern, entry.replacement), text);
}

/** Scrubs every string in a JSON-like payload. */
export function scrubPayload(value: unknown): { value: unknown; applied: boolean } {
  let applied = false;
  const walk = (item: unknown): unknown => {
    if (typeof item === "string") {
      const scrubbed = scrubSecrets(item);
      if (scrubbed !== item) applied = true;
      return scrubbed;
    }
    if (Array.isArray(item)) return item.map(walk);
    if (item !== null && typeof item === "object") {
      return Object.fromEntries(
        Object.entries(item as Record<string, unknown>).map(([key, entry]) => [key, walk(entry)]),
      );
    }
    return item;
  };
  return { value: walk(value), applied };
}
