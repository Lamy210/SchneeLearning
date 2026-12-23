import { z } from "zod";

export const termEntrySchema = z.strictObject({
  canonical: z.string().min(1),
  ja: z.array(z.string().min(1)),
  en: z.array(z.string().min(1)),
  abbreviations: z.array(z.string().min(1)),
  doNotTranslate: z.boolean(),
});

export type TermEntry = z.infer<typeof termEntrySchema>;

export const termDictionarySchema = z.strictObject({
  terms: z.array(termEntrySchema),
});

export interface TermDictionary {
  terms: TermEntry[];
  /** Case-folded surface form -> entry. */
  byTerm: Map<string, TermEntry>;
}

/** Surface forms of an entry that may appear in a query. */
export function surfaceForms(entry: TermEntry): string[] {
  return [...new Set([entry.canonical, ...entry.ja, ...entry.en, ...entry.abbreviations])];
}

function fold(value: string): string {
  return value.normalize("NFKC").toLowerCase();
}

/** Strips a YAML comment and surrounding whitespace. */
function stripComment(value: string): string {
  return value.replace(/\s+#.*$/, "").trim();
}

function parseScalar(raw: string): string {
  const value = stripComment(raw);
  if (value.startsWith('"')) {
    try {
      const parsed = JSON.parse(value) as unknown;
      if (typeof parsed === "string") return parsed;
    } catch {
      throw new Error(`invalid quoted value: ${value}`);
    }
  }
  if (value.startsWith("'") && value.endsWith("'") && value.length >= 2) {
    return value.slice(1, -1).replace(/''/g, "'");
  }
  return value;
}

function parseFlowList(raw: string): string[] {
  const value = stripComment(raw);
  if (!value.startsWith("[") || !value.endsWith("]")) {
    throw new Error(`expected a YAML list, got: ${value}`);
  }
  const inner = value.slice(1, -1).trim();
  if (inner === "") return [];
  return inner.split(",").map((item) => parseScalar(item));
}

/**
 * Parses the terms file (`terms: [{ canonical, ja[], en[], abbreviations[],
 * doNotTranslate }]`) with a deliberately small YAML subset: a top-level
 * `terms` sequence of mappings, flow or block lists and plain/quoted scalars.
 * Anything else fails closed.
 */
export function parseTermsYaml(content: string): TermEntry[] {
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  const entries: Record<string, unknown>[] = [];
  let current: Record<string, unknown> | undefined;
  let inTerms = false;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    if (line.trim() === "" || line.trim().startsWith("#")) continue;
    if (!inTerms) {
      if (!/^terms\s*:\s*$/.test(line)) {
        throw new Error(`terms file must start with "terms:" (got: ${line.trim()})`);
      }
      inTerms = true;
      continue;
    }
    const item = /^\s{2}-\s+([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line);
    if (item) {
      current = { [item[1] as string]: parseScalar(item[2] ?? "") };
      entries.push(current);
      continue;
    }
    const field = /^\s{4}([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line);
    if (field && current) {
      const key = field[1] as string;
      if (Object.hasOwn(current, key)) throw new Error(`duplicate field ${key} in a term entry`);
      const raw = field[2] ?? "";
      if (raw.trim() === "") {
        const list: string[] = [];
        while (/^\s{6}-\s+/.test(lines[index + 1] ?? "")) {
          index += 1;
          list.push(parseScalar((lines[index] ?? "").replace(/^\s{6}-\s+/, "")));
        }
        current[key] = list;
      } else if (raw.trim().startsWith("[")) {
        current[key] = parseFlowList(raw);
      } else {
        const scalar = parseScalar(raw);
        current[key] = scalar === "true" ? true : scalar === "false" ? false : scalar;
      }
      continue;
    }
    throw new Error(`unsupported terms file line: ${line.trim()}`);
  }
  if (!inTerms) throw new Error('terms file has no "terms:" section');
  return termDictionarySchema.parse({ terms: entries }).terms;
}

/** Builds the lookup index, rejecting a surface form claimed by two entries. */
export function loadTermDictionary(content: string): TermDictionary {
  const terms = parseTermsYaml(content);
  const byTerm = new Map<string, TermEntry>();
  for (const entry of terms) {
    for (const form of surfaceForms(entry)) {
      const key = fold(form);
      const existing = byTerm.get(key);
      if (existing && existing.canonical !== entry.canonical) {
        throw new Error(
          `term "${form}" is listed by both ${existing.canonical} and ${entry.canonical}`,
        );
      }
      byTerm.set(key, entry);
    }
  }
  return { terms, byTerm };
}

export interface ExpandedQuery {
  /** The query words, always unchanged (RET-005: never delete them). */
  original: string[];
  /** Alternative spellings to OR into the query. */
  expanded: string[];
  /** Terms that appear and must not be split or translated. */
  doNotTranslate: string[];
  matched: TermEntry[];
}

function appears(query: string, form: string): boolean {
  const folded = fold(query);
  const needle = fold(form);
  if (needle === "") return false;
  // Latin terms match whole words; Japanese/other terms match as substrings.
  if (/^[a-z0-9._-]+$/.test(needle)) {
    const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`, "i").test(folded);
  }
  return folded.includes(needle);
}

/**
 * Expands the terms found in a query into their alternatives (JA<->EN,
 * abbreviations) without removing the original words. doNotTranslate terms are
 * reported and never expanded.
 */
export function expandQuery(query: string, dictionary: TermDictionary): ExpandedQuery {
  const matched: TermEntry[] = [];
  for (const entry of dictionary.terms) {
    if (surfaceForms(entry).some((form) => appears(query, form))) matched.push(entry);
  }
  const doNotTranslate = matched
    .filter((entry) => entry.doNotTranslate)
    .map((entry) => entry.canonical);
  const expanded = new Set<string>();
  for (const entry of matched) {
    if (entry.doNotTranslate) continue;
    for (const form of surfaceForms(entry)) {
      if (!appears(query, form)) expanded.add(form);
    }
  }
  return {
    original: query.split(/\s+/).filter((word) => word.length > 0),
    expanded: [...expanded].sort(),
    doNotTranslate,
    matched,
  };
}
