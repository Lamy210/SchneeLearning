## Why

Embeddingなしでは意味的な日英横断が限定的である。P1で多言語Embeddingを任意の追加アームとして導入し、日本語・英語間の意味検索を強化する。ただしモデルがなくても検索が動くことを維持する。確定方針12とADR-0019に基づく。

## What Changes

- Transformers.js と multilingual-e5-small によるEmbeddingアームを実装する（任意・遅延ロード）。
- `query:` / `passage:` プレフィックスとL2正規化を実装する。
- ベクトルを `contentHash` に紐づけて保存し、内容変更で無効化する。
- 正確なコサインスキャン（チャンク処理、メモリ上限）を実装する。
- モデル未導入・失敗時のフォールバックを実装する。
- RecallBenchでEmbeddingあり/なしを比較する。
- 対応言語マトリクスを更新する。

## Capabilities

### New Capabilities

### Modified Capabilities

- `retrieval`: denseアーム、ベクトル保存、フォールバックを追加する。

## Impact

- `src/retrieval/dense/`
- 任意依存: `@huggingface/transformers`（Apache-2.0）、モデル（MIT）。
- モデルは初回取得後にローカルキャッシュし、オフラインで使う。
- 外部Embedding APIは既定無効。
