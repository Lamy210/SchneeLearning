# 適応検索の評価（P0-mini, dev）

`schnee adaptive evaluate` / `schnee adaptive activate` を P0-mini（8ケース、全ケース `split: dev`）で実行した記録。
コマンドとゲートは `src/cli/commands/adaptive.ts`、`src/eval/adaptive-comparison.ts`、`src/retrieval/adaptive.ts`。

## 方法

- 同一コーパス・同一ケースを、固定設定（`bm25: 1.0`, `trigram: 0.8`, `feature: 0.6`）と適応設定の2つの独立したインメモリ索引で実行する。
- 候補（candidate）は「有効化した場合の計画」として評価する（`selectAdaptivePlan` は active 以外を固定設定へフォールバックするため）。評価結果は保存状態を変えず、ゲート通過時のみ `activate` が履歴に記録する。
- ゲート（ADAPT-003）は Hit Rate が固定設定を上回り、かつ権限違反・失効混入が0件のときのみ有効化する。
- 候補プロファイルは `DEFAULT_BOUNDS`（重み 0〜2、候補 8〜100、許可アームは語彙3種）内にクランプされる。

## 結果（実測）

固定設定の P0-mini: Hit Rate@10 **0.625**、Recall@10 **0.750**、MRR **0.625**、nDCG@10 **0.750**、権限違反・失効混入 0件。

| 候補 | Hit Rate | 差分 | ゲート |
| --- | --- | --- | --- |
| `natural: { trigram: 1.4, bm25: 1.1 }` | 0.625 | 0.000 | 不採用（no-improvement） |
| `natural: { enabledArms: ["trigram"] }` | 0.375 | **-0.250** | 不採用（no-improvement） |
| `natural` の bm25 / feature 単独強化、3アーム併用 | 0.625 | 0.000 | 不採用 |
| `mixed` の trigram 強化 | 0.625 | 0.000 | 不採用 |
| `identifier` / `error-code` の bm25 優先 | 0.625 | 0.000 | 不採用 |

全アームの有効/無効の組み合わせと候補上限（8/100）も探索したが、Hit Rate 0.625 を上回る候補はなかった。

## 結論

- ゲートはすべての候補を **不採用** とした。履歴は `schnee adaptive history` に残り、ロールバックも可能。
- P0-mini は8ケースのスモークセットであり、適応の優越性を判定する検出力がない。これは適応の失敗ではなく、データセットの限界である。
- RecallBench の実データ（800ケース予定）が揃った時点で同じゲートを再実行し、採否を再判定する。それまで適応設定は固定設定（プロファイルなし）を既定とする。
