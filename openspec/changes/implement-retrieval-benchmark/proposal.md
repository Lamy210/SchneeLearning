## Why

検索の改善を口約束にしないため、再現可能な評価基盤が必要。権限違反や失効知識の混入は品質以前の重大な不合格であり、指標に含めなければならない。RecallBench仕様（`docs/evaluation/recallbench.md`）を実装可能なChangeとして確立する。

## What Changes

- データセットスキーマ（ケース、コーパス、正解、スコープ、有効性、権限、split）を実装する。
- 8分類（日本語→日本語、英語→英語、日本語→英語、英語→日本語、混在、識別子、no-answer、古い/競合/失効/権限外）のP0縮小版を作成する。
- 指標（Precision@K、Recall@K、MRR、nDCG@K、Hit Rate、No-answer Accuracy、False Positive Rate、Skill Routing Accuracy、Unauthorized Retrieval Rate、Revoked Knowledge Retrieval Rate、Invalid Knowledge Retrieval Rate（superseded/expired/quarantined）、Duplicate Retrieval Rate、レイテンシp50/p95/p99、メモリ、CPU、索引容量、索引更新時間、コンテキストトークン）を実装する。
- 比較対象（なし、キーワード、BM25、trigram、Feature Hashing、repo-lessons方式、ハイブリッド、完全パイプライン）のランナーを実装する。
- 環境情報とデータセットハッシュを記録する再現可能なレポートを実装する。
- dev/test分離とP0-miniの明示を行う。

## Capabilities

### New Capabilities

- `evaluation`: データセット、指標、比較、再現性、P0-miniの検索評価。

### Modified Capabilities

## Impact

- `bench/` と `src/cli/bench`。
- 実装済み検索（`implement-bilingual-search`）を測定する。
- 競合OSSは独立環境で実行し、製品に内包しない。
