## 1. モデル基盤

- [x] 1.1 `EmbeddingModel` ポートと Transformers.js アダプターを実装する（遅延ロード、失敗隔離）。
- [x] 1.2 `query:` / `passage:` プレフィックスとL2正規化を実装する。
- [x] 1.3 512トークン超過のチャンク分割を実装する。
- [x] 1.4 モデルキャッシュとハッシュ記録、オフライン動作を実装する。

## 2. ベクトル保存

- [x] 2.1 `doc_vectors(id, vector BLOB, content_hash, model_id)` を追加する。
- [x] 2.2 内容/モデル変更時の無効化を実装する。
- [x] 2.3 正確なコサインスキャンをチャンク処理・メモリ上限付きで実装する。

## 3. 検索統合

- [x] 3.1 denseアームをRRFへ統合する（スコア加算なし）。
- [x] 3.2 権限・有効性フィルタを通過させる。
- [x] 3.3 フォールバック（未導入/失敗/低メモリ）を実装する。

## 4. 評価

- [x] 4.1 RecallBenchでEmbeddingあり/なしを比較する。
- [x] 4.2 カテゴリ別指標、p95、RSS、索引容量を報告する。
- [ ] 4.3 `docs/specifications/search-engine.md` の言語対応マトリクスを実測で更新する。

## 5. 検証

- [x] 5.1 オフライン/低メモリ/失効混入テスト。
- [x] 5.2 `openspec validate implement-multilingual-embeddings --strict`。
