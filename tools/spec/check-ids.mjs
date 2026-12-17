#!/usr/bin/env node
// SchneeLearning 要件IDレジストリ検査。
// - 同一IDが異なる意味で定義されていないか
// - すべてのIDが docs/requirements.json の名前空間に属するか
// - Change-local の予約接頭辞が所有Changeの外で使われていないか
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const registry = JSON.parse(readFileSync(join(root, "docs/requirements.json"), "utf8"));

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name.startsWith(".git")) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (p.endsWith(".md")) out.push(p);
  }
  return out;
}

const files = [
  ...walk(join(root, "docs")),
  ...walk(join(root, "openspec")),
  join(root, "README.md"),
];

// 定義の抽出:
// 1) 行頭（- 任意）のバッククォートID
// 2) 正本系文書の表の先頭セルにあるID（参照表のノイズを避けるため対象を限定）
const defRe = /^\s*(?:-\s*)?`([A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*-\d{2,3})`\s*(.*)$/;
const tableDefRe = /^\|\s*`?([A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*-\d{2,3})`?\s*\|\s*(.*)$/;
const isCanonical = (rel) =>
  /(^|\/)(specifications|evaluation|architecture)\//.test(rel) ||
  /(product-requirements|roadmap)\.md$/.test(rel) ||
  /(^|\/)adr\//.test(rel) ||
  rel.startsWith("openspec/changes/");
const definitions = new Map();
for (const file of files) {
  const rel = relative(root, file);
  const lines = readFileSync(file, "utf8").split("\n");
  lines.forEach((line, i) => {
    let m = line.match(defRe);
    if (!m && isCanonical(rel)) m = line.match(tableDefRe);
    if (!m) return;
    const [, id, context] = m;
    const entry = { file: rel, line: i + 1, context: context.slice(0, 80) };
    const list = definitions.get(id) ?? [];
    list.push(entry);
    definitions.set(id, list);
  });
}

const findings = [];
for (const [id, entries] of definitions) {
  const contexts = new Set(entries.map((e) => e.context));
  if (contexts.size > 1) {
    findings.push(`AMBIGUOUS ${id}: ${entries.map((e) => `${e.file}:${e.line}`).join(", ")}`);
  }
  const family = registry.families
    .filter((f) => id.startsWith(f.prefix))
    .sort((a, b) => b.prefix.length - a.prefix.length)[0];
  if (!family) findings.push(`UNREGISTERED ${id} at ${entries[0].file}:${entries[0].line}`);
}

for (const r of registry.reservedChangePrefixes) {
  const owned = `openspec/changes/${r.change}/`;
  for (const [id, entries] of definitions) {
    if (!id.startsWith(r.prefix)) continue;
    for (const e of entries) {
      if (!e.file.startsWith(owned)) {
        findings.push(
          `OUT_OF_NAMESPACE ${id} (${r.prefix} is reserved for ${r.change}) at ${e.file}:${e.line}`,
        );
      }
    }
  }
}

function textOf(path) {
  if (statSync(path).isDirectory())
    return walk(path)
      .map((f) => readFileSync(f, "utf8"))
      .join("\n");
  return readFileSync(path, "utf8");
}
for (const f of registry.families) {
  const path = join(root, f.canonical);
  try {
    statSync(path);
  } catch {
    findings.push(`MISSING_CANONICAL ${f.prefix} -> ${f.canonical}`);
    continue;
  }
  if (!textOf(path).includes(f.prefix)) {
    findings.push(`UNUSED_FAMILY ${f.prefix} (prefix not present in ${f.canonical})`);
  }
}

findings.sort();
for (const f of findings) console.log(f);
console.log(
  `checked ${definitions.size} ids across ${files.length} files; findings: ${findings.length}`,
);
process.exit(findings.length ? 1 : 0);
