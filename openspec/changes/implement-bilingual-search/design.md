## 背景（Context）

検索エンジンは、日本語、英語、混在クエリ、識別子、エラーコードを、Embeddingモデルなしで扱う必要がある。`node:sqlite` では SQLite 3.53.1 の FTS5 unicode61/trigram が動作することをローカル確認済み（Node 24.18.0）。`Intl.Segmenter` も Node 24 で利用できる。関連: `docs/specifications/search-engine.md`。

## 目標 / 非目標（Goals / Non-Goals）

- 目標: 安定した順位のハイブリッド語彙検索、識別子の完全一致、スコープ安全なフィルタ、決定的な結果、将来のdenseアーム追加。
- 非目標: Embedding（次のP1 Change）、学習型ランカー、外部検索エンジン、LLM翻訳。

## 決定（Decisions）

- **単一索引ではなく複数の語彙アーム。** 各表現は異なる失敗をする（BM25は語彙外、trigramは短語、完全一致は言い換え）。代替: trigram単一索引（単純だが英語の語意味と短語に弱い）。
- **スコア加算ではなくRRF。** アームのスコアは比較不能。代替: min-max正規化（クエリごとに不安定、外れ値に弱い）。ADR-0020参照。
- **日本語は事前分割列 + trigram。** 代替: trigramのみ（単語レベルのBM25を失う）、kuromoji（重い辞書。RecallBenchで差が証明された場合のみ再検討）。
- **モデル不要のベクトルアームとしてFeature Hashing。** 符号付き文字2-3gram + 語TF-IDF、2048次元、線形スキャン上のコサイン。代替: ベクトルアームなし（誤字・部分一致の頑健性を失う）、実Embedding（P1）。
- **ランキング前にフィルタ。** 認可はクエリ条件であり、表示フィルタではない。代替: 後段フィルタ（順位の副作用で漏れうる）。
- **完全一致は優先ティアとして融合順の前に置く。** RRFの重みは持たせず（ブールのアームが融合を支配しない）、同一ティア内はRRF、同点は完全一致順位で解決する（識別子・エラーコードの取りこぼしを防ぐ）。

## 索引設計（論理）

```text
doc_meta(id PK, kind, scope_level, org_id, repo_id, component, status, revoked_at, expires_at, content_hash, language)
doc_exact(id, field, value)                  -- 識別子/パス/ルール/エラー/SHA
doc_bm25  USING fts5(id UNINDEXED, title, body_segmented, tags, tokenize='unicode61 remove_diacritics 2')
doc_trigram USING fts5(id UNINDEXED, body_normalized, tokenize='trigram')
doc_features(id, vector BLOB, dims, idf_version, content_hash) -- P0 Feature Hashing
doc_vectors(id, vector BLOB, content_hash)                      -- P1 Embedding
```

有効性は `doc_meta` に複製し、すべてのクエリビルダーが結合する。

## ランキング

`RRF(d) = Σ w_arm / (60 + rank_arm(d))`。初期重み: bm25 1.0、trigram 0.8、feature 0.6、dictionary 0.6、dense 1.0（P1）。完全一致は優先ティアとして融合順の前に置き、同一ティア内はRRF、同点は完全一致順位で解決する。RRFの重みは持たない。重みはRecallBenchのdevで調整し、testでは固定する。

## リスク / トレードオフ（Risks / Trade-offs）

- [日本語分割の品質] → trigram + bigramフォールバック、RecallBenchで評価、kuromojiは証拠がある場合のみ。
- [FTS5クエリインジェクション] → トークンを引用・エスケープし、生のユーザー入力を連結しない。
- [複数表現による索引肥大] → 計測する。trigramが最大なので無効化可能にする。
- [FeatureアームのO(N·d)スキャン] → 2048次元、チャンク処理。計測が必要なら索引化。
- [同点による非決定性] → IDによる安定したタイブレーク。
- [スコープフィルタのバグ] → 必須ビルダー、セキュリティテスト、生SQL経路の禁止。

## 移行計画（Migration Plan）

新しい索引テーブルは再構築可能: 削除して `schnee index rebuild`。ユーザーデータの移行はない。

## 未決事項（Open Questions）

- 最終次元数（1024/2048/4096）とアームの重み。
- MMRを既定で有効にするか。
- 知識種別ごとのFTS5列重み。
