# ADR-0017: BM25・Feature Hashing・Embeddingを目的別に組み合わせる

| 項目 | 値 |
| --- | --- |
| Status | Proposed |
| Date | 2026-12-17 |
| Deciders | Lamy210 |
| Related | ADR-0016, ADR-0018, ADR-0020 |

## Context

各検索方式は異なる失敗をする。BM25は語彙一致に強く語彙外に弱い。Feature Hashing（文字N-gram+語TF-IDF）は表記揺れ・短クエリに強いが意味を持たない。Embeddingは意味・言語横断に強いが、識別子や完全一致に弱く、モデル依存・重い。単一方式ではRecallBenchの全カテゴリを満たせない。

## Decision

- **完全一致**: 識別子、パス、ルールID、エラーコード、SHA。
- **BM25**: 自然言語の主軸（英語、分割済み日本語）。
- **trigram**: CJK・部分一致。
- **Feature Hashing**: 表記揺れ・短語・語彙外の補完（1024/2048次元）。
- **辞書**: 日英用語・略語の展開。
- **Embedding（P1）**: 意味・言語横断の追加アーム。
- 統合はRRF（ADR-0020）。生スコアを加算しない。

## Alternatives

| 代替 | 利点 | 不採用理由 |
| --- | --- | --- |
| BM25のみ | シンプル | 日本語・表記揺れ・意味に弱い |
| Embeddingのみ | 意味 | P0で必須依存になる。識別子に弱い |
| Feature Hashingのみ | 軽量 | 精度不足 |
| BM25+Embedding（2方式） | バランス | 識別子・CJKの完全一致を失う |
| 多段組み合わせ（採用） | 各方式の強み | 複雑さ |

## Consequences

- 良い: Embeddingなしで成立。段階的に強化可能。
- 悪い: 重みの調整が必要。インデックスの多重管理。
- 対策: RecallBenchでアブレーション。アームは独立に無効化可能。

## Security Considerations

- どのアームも権限・有効性フィルタを通過させる。
- Embeddingモデルはローカル・固定・ハッシュで管理。

## Reconsideration Conditions

- RecallBenchでアームの寄与がゼロと判明した場合。
- 単一モデルで全カテゴリを満たせる証拠が得られた場合。

## References

- `docs/specifications/search-engine.md` 第3節
