import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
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
  /** Case-folded surface forms per canonical term (precomputed for expansion). */
  forms: Map<string, string[]>;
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

function assertRest(quoted: string, rest: string): void {
  if (rest.trim().length > 0 && !/^\s+#/.test(rest)) {
    throw new Error(`unexpected content after ${quoted}: ${rest.trim()}`);
  }
}

function parseScalar(raw: string): string {
  const value = raw.trim();
  if (value.startsWith('"')) {
    const match = /^"(?:[^"\\]|\\.)*"/.exec(value);
    if (!match) throw new Error(`unterminated double-quoted value: ${value}`);
    assertRest(match[0], value.slice(match[0].length));
    try {
      return JSON.parse(match[0]) as string;
    } catch {
      throw new Error(`invalid double-quoted value: ${match[0]}`);
    }
  }
  if (value.startsWith("'")) {
    const match = /^'(?:[^']|'')*'/.exec(value);
    if (!match) throw new Error(`unterminated single-quoted value: ${value}`);
    assertRest(match[0], value.slice(match[0].length));
    return match[0].slice(1, -1).replace(/''/g, "'");
  }
  return stripComment(value);
}

function splitFlowItems(inner: string): string[] {
  const items: string[] = [];
  let current = "";
  let quote: '"' | "'" | undefined;
  for (let index = 0; index < inner.length; index += 1) {
    const char = inner[index] as string;
    if (quote !== undefined) {
      current += char;
      if (char === quote) {
        if (quote === "'" && inner[index + 1] === "'") {
          current += "'";
          index += 1;
        } else {
          quote = undefined;
        }
      } else if (quote === '"' && char === "\\") {
        current += inner[index + 1] ?? "";
        index += 1;
      }
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      current += char;
    } else if (char === ",") {
      items.push(current);
      current = "";
    } else {
      current += char;
    }
  }
  if (quote !== undefined) throw new Error(`unterminated quoted value in list: ${inner}`);
  items.push(current);
  // A single trailing comma is valid YAML; any other empty item is malformed.
  if ((items.at(-1) ?? "").trim() === "") items.pop();
  return items.map((item) => {
    const parsed = parseScalar(item);
    if (parsed.length === 0) throw new Error(`empty item in YAML list: ${inner}`);
    return parsed;
  });
}

function parseFlowList(raw: string): string[] {
  const value = raw.trim();
  if (!value.startsWith("[")) throw new Error(`expected a YAML list, got: ${value}`);
  let quote: '"' | "'" | undefined;
  for (let index = 1; index < value.length; index += 1) {
    const char = value[index] as string;
    if (quote !== undefined) {
      if (char === quote) {
        if (quote === "'" && value[index + 1] === "'") index += 1;
        else quote = undefined;
      } else if (quote === '"' && char === "\\") index += 1;
      continue;
    }
    if (char === '"' || char === "'") quote = char;
    else if (char === "]") {
      assertRest("[...]", value.slice(index + 1));
      return splitFlowItems(value.slice(1, index));
    }
  }
  throw new Error(`unterminated YAML list: ${value}`);
}

/**
 * Parses the terms file (`terms: [{ canonical, ja[], en[], abbreviations[],
 * doNotTranslate }]`) with a deliberately small YAML subset: a top-level
 * `terms` sequence of mappings, flow or block lists and plain/quoted scalars.
 * Anything else fails closed.
 */
export function parseTermsYaml(content: string): TermEntry[] {
  const lines = content
    .replace(/^\uFEFF/, "")
    .replace(/\r\n/g, "\n")
    .split("\n");
  const entries: Record<string, unknown>[] = [];
  let current: Record<string, unknown> | undefined;
  let inTerms = false;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    if (line.trim() === "" || line.trim().startsWith("#")) continue;
    if (!inTerms) {
      if (!/^terms\s*:$/.test(stripComment(line))) {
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
  const forms = new Map<string, string[]>();
  const canonicals = new Set<string>();
  for (const entry of terms) {
    const canonical = fold(entry.canonical);
    if (canonicals.has(canonical)) throw new Error(`duplicate term entry: ${entry.canonical}`);
    canonicals.add(canonical);
    const folded = surfaceForms(entry).map(fold);
    forms.set(entry.canonical, folded);
    for (const form of folded) {
      const existing = byTerm.get(form);
      if (existing && existing.canonical !== entry.canonical) {
        throw new Error(
          `term "${form}" is listed by both ${existing.canonical} and ${entry.canonical}`,
        );
      }
      byTerm.set(form, entry);
    }
  }
  return { terms, byTerm, forms };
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

function queryTokens(folded: string): Set<string> {
  // Latin and digit runs are their own tokens even when glued to Japanese
  // ("SQLiteの設定" contains "sqlite").
  return new Set(folded.match(/[\p{Script=Latin}\p{N}]+/gu) ?? []);
}

/**
 * Latin forms match whole tokens (so `auth` does not match inside `author` or
 * `über`, and `_` separates); forms with punctuation and non-Latin forms match
 * as substrings.
 */
function matches(tokens: ReadonlySet<string>, foldedQuery: string, form: string): boolean {
  const needle = fold(form);
  if (needle === "") return false;
  if (/^[\p{Script=Latin}\p{N}]+$/u.test(needle)) return tokens.has(needle);
  return foldedQuery.includes(needle);
}

/**
 * Expands the terms found in a query into their alternatives (JA<->EN,
 * abbreviations) without removing the original words. doNotTranslate terms are
 * reported and never expanded.
 */
export function expandQuery(query: string, dictionary: TermDictionary): ExpandedQuery {
  const foldedQuery = fold(query);
  const tokens = queryTokens(foldedQuery);
  const matched: TermEntry[] = [];
  for (const entry of dictionary.terms) {
    const forms = dictionary.forms.get(entry.canonical) ?? surfaceForms(entry).map(fold);
    if (forms.some((form) => matches(tokens, foldedQuery, form))) matched.push(entry);
  }
  const doNotTranslate = matched
    .filter((entry) => entry.doNotTranslate)
    .map((entry) => entry.canonical);
  const expanded = new Set<string>();
  for (const entry of matched) {
    if (entry.doNotTranslate) continue;
    for (const form of surfaceForms(entry)) {
      if (!matches(tokens, foldedQuery, form)) expanded.add(form);
    }
  }
  return {
    original: query.split(/\s+/).filter((word) => word.length > 0),
    expanded: [...expanded].sort(),
    doNotTranslate,
    matched,
  };
}

/** Git-managed dictionary location under the memory root. */
export const TERMS_FILE = "terms.yaml";

/** Loads `.schnee/terms.yaml` under a working directory, if present. */
export function loadTermDictionaryFromCwd(cwd: string): TermDictionary | undefined {
  const path = join(cwd, ".schnee", TERMS_FILE);
  if (!existsSync(path)) return undefined;
  try {
    return loadTermDictionary(readFileSync(path, "utf8"));
  } catch (error) {
    // SRCH-012: arm failure must not crash the search process.
    console.error(
      `Failed to load term dictionary at ${path}: ${error instanceof Error ? error.message : String(error)}`,
    );
    return undefined;
  }
}
