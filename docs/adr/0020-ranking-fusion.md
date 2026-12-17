# ADR-0020: 検索ランキングはRRFで統合し、生スコアを加算しない

| 項目 | 値 |
| --- | --- |
| Status | Proposed |
| Date | 2026-12-17 |
| Deciders | Lamy210 |
| Related | ADR-0016, ADR-0017, ADR-0018, `docs/specifications/search-engine.md` |

## Context

アームごとのスコアは意味が異なる（BM25は負の値をとりうる、コサインは-1..1、完全一致はブール、Feature Hashingはコサイン）。正規化して加算する方法は、分布の仮定と外れ値に敏感で、アーム追加のたびに再調整が必要になる。repo-lessonsも `w/(60+rank)` のRRF様式を使っている（確認済み）。

## Decision

Reciprocal Rank Fusion（RRF）を採用する。

```
score(d) = Σ_arm w_arm / (k + rank_arm(d)),  k = 60
```

初期重み（暫定）: bm25 1.0、trigram 0.8、feature 0.6、dictionary 0.6、dense 1.0。完全一致はRRFのアームではなく、優先ティアとして融合順の前に配置し、同一ティア内はRRFスコア、同点は完全一致順位で解決する（重みを持たない）。重みはRecallBenchのdevで調整し、testで固定する。再ランキングは融合後に行い、RRFスコアを再計算しない（順位の並べ替えのみ）。MMRで多様性を確保する。

## Alternatives

| 代替 | 利点 | 不採用理由 |
| --- | --- | --- |
| 生スコアの重み付き加算 | 情報量が多い | スケール・分布が異なり、無条件加算は誤り |
| min-max正規化加算 | 直感的 | 外れ値・アームごとの分布に敏感、クエリごとに不安定 |
| Borda count | 単純 | 順位差の情報を失う、タイに弱い |
| 学習型ランカー（LambdaMART等） | 高精度 | 学習データとモデル管理が必要（P2以降） |
| RRF（採用） | スケール不変、頑健、実績 | アームごとの重みは依然調整が必要 |

## Consequences

- 良い: アーム追加・無効化が容易。スコアの意味を混在させない。
- 悪い: アーム内のスコア差（大差 vs 僅差）を無視する。
- 対策: 再ランキングとMMRで補い、評価で確認。

## Security Considerations

- 融合前に権限・有効性フィルタを適用する（ランキングで漏らさない）。
- 完全一致のタイブレークは、失効・権限外を復活させない。

## Reconsideration Conditions

- 学習型ランカーがRecallBenchで明確に優位かつデータ管理が可能な場合。
- アーム数が増えてRRFの限界が実測された場合。

## References

- `docs/specifications/search-engine.md` 第6節
