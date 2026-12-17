# ADR-0021: 検索評価と学習評価を分離する

| 項目 | 値 |
| --- | --- |
| Status | Proposed |
| Date | 2026-12-17 |
| Deciders | Lamy210 |
| Related | ADR-0007, `docs/evaluation/recallbench.md`, `docs/evaluation/learningbench.md` |

## Context

検索精度（正しい知識が返るか）と学習効果（返された知識が実際にタスク成功率を上げるか）は別物である。検索が良くても学習内容が誤っていれば失敗するし、学習が良くても検索が外せば使われない。混合すると原因を特定できない。

## Decision

RecallBench（検索: Precision/Recall/MRR/nDCG/Hit、権限・失効、レイテンシ等）とLearningBench（学習: 再発率、成功率、誤学習率、一般化、コスト、クライアント間共有）を独立した評価基盤として設計・実装する。データセット・指標・合否も別々に管理し、相互参照はするが混同しない。

## Alternatives

| 代替 | 利点 | 不採用理由 |
| --- | --- | --- |
| 単一のエンドツーエンド評価 | 現実に近い | 原因が分離できない |
| 検索のみ | 安い・速い | 学習の誤りを見逃す |
| 学習のみ | 効果が分かる | 検索の劣化を検出できない |
| 分離+相互参照（採用） | 原因特定、段階的最適化 | 2つの評価基盤の実装コスト |

## Consequences

- 良い: 改善の寄与を分解できる。失敗の原因を切り分けられる。
- 悪い: 評価の実装・維持が二倍。
- 対策: 共通のデータ形式・実行基盤・環境記録を再利用する。

## Security Considerations

- 両方で権限違反・失効混入を重大な不合格条件とする。
- 評価データに機密を含めない（匿名化）。

## Reconsideration Conditions

- 評価基盤の保守コストが高すぎ、実務上使われなくなった場合。
- 標準的なエージェント評価スイートが確立した場合。

## References

- `docs/evaluation/recallbench.md`
- `docs/evaluation/learningbench.md`
