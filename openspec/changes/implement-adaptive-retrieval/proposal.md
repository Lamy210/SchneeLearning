## Why

固定のアーム重みはクエリ種別によって最適でない（識別子には完全一致、自然言語にはBM25/意味、日本語にはtrigram）。しかし自己調整は暴走・過適合の危険がある。評価で裏付けられた範囲でのみ適応化する。

## What Changes

- クエリ分類に基づくアーム選択・重み・候補上限の適応を実装する。
- 調整可能なパラメータを有界にし、履歴と根拠を記録する。
- RecallBenchで固定設定に対する優位性を検証するゲートを実装する。
- 失敗時・未知クエリ時の固定設定フォールバックを実装する。
- 設定のロールバックを可能にする。
- 権限外・失効結果を学習信号に使わない。

## Capabilities

### New Capabilities

### Modified Capabilities

- `retrieval`: クエリ適応の計画・重み・評価ゲートを追加する。

## Impact

- `src/retrieval/adaptive/`
- `implement-retrieval-benchmark` と `implement-multilingual-embeddings` に依存する。
- 適応の学習は制御プレーンではなく検索設定のみ。
