# ADR-0018: ベクトル検索は正確スキャンから始め、必要時にsqlite-vecを使う

| 項目 | 値 |
| --- | --- |
| Status | Proposed |
| Date | 2026-12-17 |
| Deciders | Lamy210 |
| Related | ADR-0005, ADR-0017, ADR-0019, `docs/research/technology-selection.md` |

## Context

P1でEmbeddingを導入する。100k文書×384次元は約153MB（Float32）。正確なコサインスキャンは単純・決定的・追加依存なしだが、件数と次元が増えると遅い。`sqlite-vec` は便利だがpre-v1で、README自身が破壊的変更を警告し、安定版はv0.1.9（2026-03-31）、ANNはalpha系、独立追跡では保守停滞が指摘される。HNSW系は高速だがネイティブ依存と再現率の調整が必要。専用ベクトルDBは外部サービスを必須にする。

## Decision

P1は正確なコサインスキャンを既定とし、対象は100k件まで。チャンク処理でメモリを抑える。性能評価でSLOを超える場合のみ `sqlite-vec`（flat、バージョン固定）をオプトイン。HNSWと専用DBは1M件規模の実測が必要になった場合にP2で再検討。Embedding未導入・ロード失敗時はdenseアームを無効化し、他アームで継続。

## Alternatives

| 代替 | 利点 | 不採用理由 |
| --- | --- | --- |
| 正確スキャン（採用） | 依存なし、完全一致、決定的 | 大規模で遅い |
| sqlite-vec | SQL統合、高速 | pre-v1、保守リスク |
| HNSW（usearch等） | 高速ANN | ネイティブ依存、再現率調整、永続化 |
| 専用ベクトルDB | 大規模 | 外部サービス必須（方針違反） |

## Consequences

- 良い: 初期の複雑性・リスク最小。後から差し替え可能。
- 悪い: 100k超で遅くなる可能性。
- 対策: `VectorIndex` ポート、評価で閾値を決定、メモリ上限を設定。

## Security Considerations

- ベクトルも知識と同じスコープ・権限フィルタを適用（ベクトルだけ返さない）。
- モデルファイルはハッシュ検証し、任意のコードを実行しない。
- Embeddingは機密を外部へ送らない（ローカル実行）。

## Reconsideration Conditions

- 100k件でp95がSLOを超えた場合。
- `sqlite-vec` がv1に到達し、保守が安定した場合。
- 1M件の要件が確定した場合。

## References

- https://github.com/asg017/sqlite-vec
- `docs/research/technology-selection.md` 第6節
