# ADR-0016: 日本語・英語検索は原文保持+多段トークナイズ+trigramで行う

| 項目 | 値 |
| --- | --- |
| Status | Proposed（確定方針: 日本語と英語、日英横断検索に対応） |
| Date | 2026-12-17 |
| Deciders | Lamy210 |
| Related | ADR-0017, ADR-0020, `docs/specifications/search-engine.md` |

## Context

日本語は空白で単語が区切られず、SQLite FTS5の `unicode61` では十分に分割できない。`trigram` はCJKの部分一致に強いが3文字未満に弱い。英語はBM25が強い。コード識別子・エラーコード・パスは原文の完全一致が必要。日本語と英語を跨ぐ検索は辞書とEmbeddingで段階的に強化する。

## Decision

- 原文を常に保持し、正規化（NFKC+小文字化）・セグメント・翻訳は派生フィールドに分離する。
- 日本語分割: `Intl.Segmenter("ja", {granularity:"word"})` を第一候補、文字bigramへフォールバック。
- 英語: 単語境界 + CamelCase/snake_caseの原文・分割形の両方。
- インデックス: FTS5 `unicode61`（事前分割テキスト）+ FTS5 `trigram` + 完全一致の通常索引。
- コード・パス・診断IDは原文のまま完全一致対象。バッククォート内は自然言語正規化しない。
- 日英横断: 辞書（P0）で語彙レベル、Embedding（P1）で意味レベル。対応範囲をマトリクスで明示。

## Alternatives

| 代替 | 利点 | 不採用理由 |
| --- | --- | --- |
| trigramのみ | 単純、日本語に強い | 3文字未満、単語の意味、英語の精度で劣る |
| kuromoji（形態素） | 日本語精度 | 重い辞書依存。RecallBenchで優位が実測されるまで不採用 |
| Intl.Segmenterのみ | 標準、軽量 | 未知語・複合語に弱い |
| 外部検索エンジン（Meilisearch等） | 多言語に強い | 追加サービスが必須になる |
| 原文+多段+trigram（採用） | 依存最小、頑健 | チューニングが必要 |

## Consequences

- 良い: 追加依存なしで日英混在が動く。Embeddingなしでも基本検索が成立。
- 悪い: 意味的な日英横断は限定的（辞書まで）。チューニングにRecallBenchが必要。
- 中: インデックス容量が増える（複数表現）。

## Security Considerations

- 正規化で識別子を破壊しない（インジェクションではないが、誤検索は安全判断を誤らせる）。
- FTS5クエリの構文インジェクションを防ぐ（トークンを引用符でエスケープ）。
- 翻訳は承認根拠にできない。

## Reconsideration Conditions

- RecallBenchで kuromoji が有意に優位な場合。
- Embeddingの日本語品質が十分で、trigramの重みを下げられる場合。

## References

- `docs/specifications/search-engine.md` 第4節
- `docs/evaluation/recallbench.md`
