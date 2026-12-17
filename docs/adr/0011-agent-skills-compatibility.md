# ADR-0011: Agent Skills標準と互換に読み書きし、独自メタデータを分離する

| 項目 | 値 |
| --- | --- |
| Status | Proposed |
| Date | 2026-12-17 |
| Deciders | Lamy210 |
| Related | ADR-0012, ADR-0014, `docs/specifications/skill-lifecycle.md`, https://agentskills.io/specification.md |

## Context

Agent Skillsは `SKILL.md`（YAML frontmatter + Markdown）を中心とするオープン標準で、Claude Code、OpenCode、Hermes等が対応する。SchneeLearningは状態・承認・根拠・権限・リスクなどの独自メタデータを必要とするが、標準frontmatterに制御情報を混ぜると他クライアントで意味不明・危険になる。

## Decision

`SKILL.md` には標準フィールド（`name`, `description`, 任意の `license`, `compatibility`, `metadata`, `allowed-tools`）のみを書き、SchneeLearningのメタデータは同ディレクトリの `schnee.skill.json` サイドカーに分離する。標準の制約（nameは1-64の小文字英数字とハイフン、ディレクトリ名一致等）を検証する。エクスポートは `Active` のみ。

## Alternatives

| 代替 | 利点 | 不採用理由 |
| --- | --- | --- |
| 標準frontmatterに独自フィールド | 単一ファイル | 他クライアントが解釈せず、制御情報が漏れる |
| 独自形式のみ | 自由 | エコシステム互換性を失う |
| サイドカー分離（採用） | 互換＋独自管理 | 2ファイルの整合性管理が必要 |
| 別リポジトリで管理 | 分離 | 配布・同期が複雑 |

## Consequences

- 良い: 標準クライアントでそのまま使える。独自の監査情報を保持。
- 悪い: 2ファイルの同期・ハッシュ管理。
- 対策: `schnee.skill.json` が `SKILL.md` の内容ハッシュを保持し、不一致を検出。

## Security Considerations

- `allowed-tools` を信頼しない。実行権限は別のcapability grantで管理する。
- 外部Skillのスクリプトは検疫・レビューまで実行しない。
- 未承認候補を自動ロードパスに置かない。

## Reconsideration Conditions

- Agent Skills標準が拡張メタデータの公式な仕組みを提供した場合。
- 標準の破壊的変更。

## References

- https://agentskills.io/specification.md
- https://opencode.ai/docs/skills/
