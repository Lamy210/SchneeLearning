#!/usr/bin/env node
// SchneeLearning 仕様リンタ。
// - 相対Markdownリンクの解決
// - コードフェンス/Mermaidの均衡
// - ADRファイルと索引の一致
// - OpenSpec Changeの必須アーティファクト
// - RequirementにScenarioが1つ以上あるか
// - 壊れた記法（**THEN】 等）
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const findings = [];
const add = (file, msg) => findings.push(`${relative(root, file)}: ${msg}`);

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name.startsWith(".git")) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

const mdFiles = [
  ...walk(join(root, "docs")),
  ...walk(join(root, "openspec")),
  join(root, "README.md"),
  join(root, "SECURITY.md"),
  join(root, "CONTRIBUTING.md"),
].filter((f) => f.endsWith(".md"));

const linkRe = /\[[^\]]*\]\(([^)#]+)(?:#[^)]*)?\)/g;
for (const file of mdFiles) {
  const text = readFileSync(file, "utf8");
  const lines = text.split("\n");

  for (const m of text.matchAll(linkRe)) {
    const target = m[1].trim();
    if (/^(https?:|mailto:|#)/.test(target)) continue;
    if (!existsSync(resolve(dirname(file), target))) add(file, `broken link: ${target}`);
  }

  const fences = lines.filter((l) => l.startsWith("```")).length;
  if (fences % 2 !== 0) add(file, `unbalanced code fences (${fences})`);

  let open = null;
  lines.forEach((line, i) => {
    if (open === null && line.startsWith("```")) open = { lang: line.slice(3).trim(), line: i + 1 };
    else if (open !== null && line.startsWith("```")) open = null;
  });
  if (open !== null) add(file, `unclosed fence opened at line ${open.line}`);

  lines.forEach((line, i) => {
    if (/\*\*(WHEN|THEN)[\]】]/.test(line)) add(file, `malformed scenario marker at line ${i + 1}`);
    if (/^####:\s/.test(line)) add(file, `malformed scenario header at line ${i + 1}`);
  });
}

// ADR索引とファイルの一致
const adrDir = join(root, "docs/adr");
const adrIndex = readFileSync(join(adrDir, "README.md"), "utf8");
const adrFiles = readdirSync(adrDir)
  .filter((f) => /^\d{4}-.*\.md$/.test(f))
  .sort();
for (const f of adrFiles) {
  if (!adrIndex.includes(f)) add(join(adrDir, "README.md"), `ADR not listed: ${f}`);
  const status = readFileSync(join(adrDir, f), "utf8").match(/^\| Status \| (.+?) \|$/m)?.[1] ?? "";
  const kind = (status.match(/(Accepted|Proposed|Superseded|Rejected)/) ?? [])[1];
  const row = adrIndex.split("\n").find((l) => l.includes(f)) ?? "";
  if (kind && !row.includes(kind))
    add(join(adrDir, "README.md"), `status mismatch for ${f}: file=${kind}`);
}
for (const m of adrIndex.matchAll(/\[ADR-\d{4}\]\((\d{4}-[^)]+\.md)\)/g)) {
  if (!adrFiles.includes(m[1]))
    add(join(adrDir, "README.md"), `index references missing ADR: ${m[1]}`);
}

// OpenSpec構造
const changesDir = join(root, "openspec/changes");
for (const name of readdirSync(changesDir)) {
  if (name === "archive" || name.startsWith(".")) continue;
  const dir = join(changesDir, name);
  if (!statSync(dir).isDirectory()) continue;
  for (const required of ["proposal.md", "tasks.md"]) {
    if (!existsSync(join(dir, required))) add(dir, `missing ${required}`);
  }
  const specDir = join(dir, "specs");
  if (!existsSync(specDir)) {
    add(dir, "missing specs/");
    continue;
  }
  for (const cap of readdirSync(specDir)) {
    const spec = join(specDir, cap, "spec.md");
    if (!existsSync(spec)) {
      add(dir, `missing spec.md for ${cap}`);
      continue;
    }
    const lines = readFileSync(spec, "utf8").split("\n");
    let currentReq = null;
    let scenarios = 0;
    const flush = () => {
      if (currentReq !== null && scenarios === 0)
        add(spec, `requirement without scenario: ${currentReq}`);
    };
    lines.forEach((line) => {
      if (line.startsWith("### Requirement:")) {
        flush();
        currentReq = line.slice("### Requirement:".length).trim();
        scenarios = 0;
      } else if (line.startsWith("#### Scenario:")) {
        scenarios += 1;
      }
    });
    flush();
  }
}

findings.sort();
for (const f of findings) console.log(f);
console.log(`checked ${mdFiles.length} markdown files; findings: ${findings.length}`);
process.exit(findings.length ? 1 : 0);
