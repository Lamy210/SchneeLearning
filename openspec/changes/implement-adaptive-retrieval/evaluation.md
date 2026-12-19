# 適応検索の評価（P0-mini, dev）

`schnee adaptive evaluate` / `schnee adaptive activate` を P0-mini（8ケース、全ケース `split: dev`）で実行した記録。
コマンドとゲートは `src/cli/commands/adaptive.ts`、`src/eval/adaptive-comparison.ts`、`src/retrieval/adaptive.ts`。

## 方法

- 同一コーパス・同一ケースを、固定設定（`bm25: 1.0`, `trigram: 0.8`, `feature: 0.6`）と適応設定の2つの独立したインメモリ索引で実行する。
- ゲート（ADAPT-003）は Hit Rate が固定設定を上回り、かつ権限違反・失効混入が0件のときのみ有効化する。
- 候補プロファイルは `DEFAULT_BOUNDS`（重み 0〜2、候補 8〜100、許可アームは語彙3種）内にクランプされる。

## 結果（実測）

候補 `natural: { trigram: 1.4, bm25: 1.1 }`:

| 指標 | 固定設定 | 適応 | 差分 |
| --- | --- | --- | --- |
| Hit Rate@10 | 0.6250 | 0.6250 | 0.0000 |
| Recall@10 | 0.7500 | 0.7500 | 0.0000 |
| MRR | 0.6250 | 0.6250 | 0.0000 |
| nDCG@10 | 0.7500 | 0.7500 | 0.0000 |
| 権限違反件数 | 0 | 0 | |
| 失効混入件数 | 0 | 0 | |

探索した他の候補（`natural` の trigram / bm25 / feature 単独強化、3アーム併用、`mixed` の trigram 強化、`identifier`・`error-code` の bm25 優先）もすべて Hit Rate 0.625 で同等だった。

## 結論

- ゲートは候補を **不採用**（`no-improvement`）とした。履歴は `schnee adaptive history` に残る。
- P0-mini は8ケースのスモークセットであり、適応の優越性を判定する検出力がない。これは適応の失敗ではなく、データセットの限界である。
- RecallBench の実データ（800ケース予定）が揃った時点で同じゲートを再実行し、採否を再判定する。それまで適応設定は固定設定（プロファイルなし）を既定とする。
