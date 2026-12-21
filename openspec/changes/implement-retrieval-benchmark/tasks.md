## 1. データセット

- [x] 1.1 ケース/コーパスのZodスキーマを定義する。
- [x] 1.2 P0-mini（8分類×少数ケース）を作成し、`suite: "p0-mini"` を付与する。
- [x] 1.3 dev/testを分離し、testを調整に使わない手順を文書化する。
- [x] 1.4 ハードネガティブ、失効/権限外/競合ケースを含める（P0-mini: ハードネガティブ2件、失効・競合・隔離・権限外・現行版ケース）。

## 2. 指標

- [x] 2.1 Precision@K、Recall@K、MRR、nDCG@K、Hit Rate@K を実装する。
- [x] 2.2 No-answer Accuracy、False Positive Rate を実装する（偽陽性・偽陰性を集計しレポートに出力）。
- [x] 2.3 Skill Routing Accuracy、Duplicate Retrieval Rate を実装する。
- [x] 2.4 Unauthorized Retrieval Rate、Revoked Knowledge Retrieval Rate、Invalid Knowledge Retrieval Rate（superseded/expired/quarantined）を実装し、0以外は不合格とする。
- [x] 2.5 レイテンシ分位点、メモリ、CPU、索引容量、更新時間、コンテキストトークンを記録する（`src/eval/resources.ts`、レポートのリソース節）。

## 3. ランナー

- [x] 3.1 B0（検索なし）、B1（キーワード）、B2（BM25）、B3（trigram）、B4（Feature Hashing）、B9（Schnee完全）を実装する（`src/eval/baselines.ts`）。
- [x] 3.2 B5（repo-lessons方式）を独立環境で実行する手順を文書化する（製品には内包しない。`docs/evaluation/recallbench.md` §5.1）。
- [x] 3.3 B6〜B8（Embedding系）はP1で追加できるインターフェースにする（`BaselineSpec` / `extraBaselines`）。
- [x] 3.4 同一コーパス・K・ウォームアップで実行する（既定でウォームアップ1回）。

## 4. 再現性と報告

- [x] 4.1 環境情報と設定/データセットハッシュを結果に記録する。
- [x] 4.2 JSON + Markdown のレポーターを実装する。
- [x] 4.3 失敗ケース一覧を出力する。
- [x] 4.4 決定性テスト（同一設定で同一結果）。

## 5. 性能

- [x] 5.1 100/1k/10k/100k のコーパスサイズで測定する（1Mは任意）。（`bun tools/eval/perf.ts`、Apple M4 / 24GB / 100 サンプル。検索 p95: 100=1.8ms / 1k=7.4ms / 10k=48.5ms / 100k≈440-460ms（同時負荷時の計測を除く）、索引構築: 57ms / 614ms / 27.3s / 約53-84s（PR #72 の rowid 対応後）、100k の索引容量 2827MB・スコープ漏洩 0・オフライン hit 100。PERF-SLO-01（10k・200ms）と PERF-SLO-02（候補、100k・500ms）を満たす。低メモリーは 1k を `bun --smol` で実施）
- [x] 5.2 並列、更新中、複数セッション、オフライン、低メモリーのシナリオを実行する。（`src/eval/scale.ts` の `measureScale`、tests/integration/eval-scale.test.ts、低メモリーは `bun --smol`）

## 6. 検証

- [x] 6.1 P0-miniが5分以内に実行できる。
- [x] 6.2 統計ユーティリティ（対応ブートストラップ、効果量、Holm補正、検出力/MDE）を実装する（`src/eval/stats.ts`、Wilson区間含む）。
- [x] 6.3 `openspec validate implement-retrieval-benchmark --strict`。
