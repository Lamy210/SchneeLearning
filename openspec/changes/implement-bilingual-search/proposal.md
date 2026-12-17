## Why

日本語と英語が混在する開発現場で、知識・エラーコード・識別子を正しく検索できることが本製品の中核。原文を壊さず、Embeddingなしでも基本検索が成立し、日英横断は段階的に強化する必要がある。確定方針12に基づく。

## What Changes

- `TextRecord`（原文・正規化・セグメント・翻訳・別名・用語参照）を実装する。
- 日本語分割（Intl.Segmenter + フォールバック）、英語分割、CamelCase/snake_caseの二重表現を実装する。
- FTS5 BM25（事前分割列）、FTS5 trigram、短語補完、完全一致索引を実装する。
- Feature Hashing（符号付き文字2-3gram + 語TF-IDF）を実装する。
- 用語辞書（JA↔EN、略語、doNotTranslate）を実装する。
- Query Planner（クエリ種別・言語判定・アーム選択）を実装する。
- RRF融合（重み付き、完全一致は優先候補保証+タイブレーク）、再ランキング、MMRを実装する。
- 権限・スコープ・有効性フィルタを検索条件段階で適用する。
- トークン予算、no-answer判定、根拠提示、利用記録を実装する。

## Capabilities

### New Capabilities

- `retrieval`: ハイブリッド検索、日英対応、ランキング、検索時制御。

### Modified Capabilities

## Impact

- `src/retrieval/` と検索インデックス。
- `implement-retrieval-benchmark` が本Changeを測定する。
- Embeddingは含まない（P1の `implement-multilingual-embeddings`）。
