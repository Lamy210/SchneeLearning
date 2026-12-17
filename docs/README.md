# 文書索引

SchneeLearning の仕様文書一式への入口。実装は未提供（仕様策定フェーズ）。

## 1. ビジョンと製品要件

| 文書 | 内容 |
| --- | --- |
| [`vision.md`](vision.md) | ビジョン、課題、原則、成功の定義 |
| [`product-requirements.md`](product-requirements.md) | PRD。`PR-*` 要件、受入条件、成功指標 |
| [`roadmap.md`](roadmap.md) | P0/P1/P2 のChange、依存関係、Exit Criteria |

## 2. アーキテクチャ

| 文書 | 内容 |
| --- | --- |
| [`architecture/overview.md`](architecture/overview.md) | システムコンテキスト、コンポーネント、モジュール依存 |
| [`architecture/pipelines.md`](architecture/pipelines.md) | 学習・検索・Skillライフサイクルのパイプライン |
| [`architecture/data-flow.md`](architecture/data-flow.md) | データフロー、正本、Git/SQLite同期 |
| [`architecture/session-handoff.md`](architecture/session-handoff.md) | セッション引き継ぎシーケンス |
| [`architecture/security-boundaries.md`](architecture/security-boundaries.md) | 信頼ゾーンと境界 |
| [`architecture/recovery.md`](architecture/recovery.md) | 障害分類と復旧フロー |

## 3. 正式仕様

| 文書 | 要件ID |
| --- | --- |
| [`specifications/learning-engine.md`](specifications/learning-engine.md) | `LEARN-*` |
| [`specifications/search-engine.md`](specifications/search-engine.md) | `SRCH-*` |
| [`specifications/skill-lifecycle.md`](specifications/skill-lifecycle.md) | `SKILL-*`, `SKILL-INV-*` |
| [`specifications/session-management.md`](specifications/session-management.md) | `SESS-*` |
| [`specifications/client-adapters.md`](specifications/client-adapters.md) | `CLNT-*` |
| [`specifications/data-contracts.md`](specifications/data-contracts.md) | `DATA-*` |
| [`specifications/security-model.md`](specifications/security-model.md) | `SEC-*`, `SEC-INV-*`, `T-*` |
| [`specifications/quality-gates.md`](specifications/quality-gates.md) | `QG-*` |
| [`specifications/quality-feedback-learning.md`](specifications/quality-feedback-learning.md) | `QFL-*` |

## 4. 評価

| 文書 | 内容 |
| --- | --- |
| [`evaluation/recallbench.md`](evaluation/recallbench.md) | 検索評価（8分類800ケース目標、指標、比較対象、性能） |
| [`evaluation/learningbench.md`](evaluation/learningbench.md) | 学習評価（7+条件、誤学習、コスト、共有効果） |
| [`evaluation/security-evaluation.md`](evaluation/security-evaluation.md) | 脅威T-01〜T-20のテストケース |
| [`evaluation/performance-evaluation.md`](evaluation/performance-evaluation.md) | SLO候補、測定方法、容量計画 |

## 5. 調査

| 文書 | 内容 |
| --- | --- |
| [`research/competitive-analysis.md`](research/competitive-analysis.md) | 競合・標準の調査（確認日、URL、SHA、未確認事項） |
| [`research/oss-evaluation.md`](research/oss-evaluation.md) | OSSの評価（採用/参考/比較/不採用） |
| [`research/technology-selection.md`](research/technology-selection.md) | 技術選定の比較と決定 |

## 6. 意思決定

- [`adr/README.md`](adr/README.md): ADR 30件の索引（Accepted/Proposed）
- [`traceability.md`](traceability.md): 要件ID ↔ ADR ↔ Change ↔ 受入条件 ↔ 評価
- [`review/design-review.md`](review/design-review.md): 独立レビューと再レビューの記録
- [`glossary.md`](glossary.md): 用語集

## 7. OpenSpec

- [`../openspec/specs/README.md`](../openspec/specs/README.md): ベースラインspec（現在は空。Changeのアーカイブで生成）
- [`../openspec/changes/`](../openspec/changes/): 26のChange（P0 15、P1 5、P2 6）

検証:

```sh
openspec list
openspec validate --all --strict
```

## 8. 読み方の推奨順

1. `vision.md` → `product-requirements.md`
2. `architecture/overview.md` → `architecture/pipelines.md`
3. `specifications/learning-engine.md` → `search-engine.md` → `skill-lifecycle.md`
4. `specifications/security-model.md` → `quality-gates.md`
5. `evaluation/*`
6. `adr/README.md` → `traceability.md`
7. `../openspec/changes/`（実装単位）
