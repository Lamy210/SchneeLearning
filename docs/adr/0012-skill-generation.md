# ADR-0012: Skillは経験から生成し、検証と承認を経て進化させる

| 項目 | 値 |
| --- | --- |
| Status | Proposed（確定方針: 学習候補を自動生成する） |
| Date | 2026-12-17 |
| Deciders | Lamy210 |
| Related | ADR-0011, ADR-0013, ADR-0014, `docs/specifications/skill-lifecycle.md` |

## Context

AutoSkill等は対話・軌跡からSkillを抽出し、add/merge/discardでバージョン更新する。一方、自動生成Skillを無検証でエージェントにロードすると、誤った手順・危険なスクリプト・過剰一般化が実行リスクになる。

## Decision

Skill生成は「候補生成（自動）→検証→独立レビュー→リスクベース承認→有効化」のパイプラインとする。生成方式は、決定的テンプレート（手順の構造化）を第一、LLMによるコンパイルを任意の補助とする。バイリンガル生成は原文と翻訳を分離して保持する。進化（更新・統合）は新バージョンとして行い、承認済みの旧版を上書きしない。ロールバックは過去内容からの新バージョン作成で行う。

## Alternatives

| 代替 | 利点 | 不採用理由 |
| --- | --- | --- |
| 完全自動生成・自動有効化 | 人手不要 | 危険、誤学習、責任不明 |
| 人間が完全手書き | 安全 | スケールしない、学習の意味がない |
| 生成+自動テストのみ | 中間 | テストで検出できない危険（権限・過剰一般化） |
| 生成+検証+承認（採用） | 安全と自動化の両立 | 承認コスト |

## Consequences

- 良い: 再利用可能な手順を蓄積しつつ、危険を制御。
- 悪い: 承認待ちの滞留。
- 対策: リスクR0/R1は自動/独立レビュー、R2のみ人間に限定。バッチで提示。

## Security Considerations

- 生成者と承認者を分離。
- 実行権限は承認と別。
- 外部Skillのスクリプトは検疫。
- 生成根拠（イベント、コミット）を必須にし、削除しない。

## Reconsideration Conditions

- 自動生成の品質がLearningBenchで十分に高く、承認を緩和できる証拠が得られた場合（人間承認の原則は維持）。
- Agent Skills標準が評価・進化の仕様を提供した場合。

## References

- `docs/specifications/skill-lifecycle.md`
- AutoSkill: https://github.com/ECNU-ICALK/AutoSkill （設計参考のみ）
