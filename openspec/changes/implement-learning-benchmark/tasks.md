## 1. ハーネス

- [x] 1.1 タスク定義（初期リポジトリSHA、目的、期待結果、採点基準）のスキーマを実装する（`src/eval/learning-task.ts`）。
- [x] 1.2 モデル・温度・シード・ツール設定を固定する実行環境を実装する。
- [x] 1.3 条件A〜G2の切替を実装する。
- [x] 1.4 dev/test分離とリーク検査を実装する（`checkLearningTaskSplit` / `assertLearningTaskSplit`）。

## 2. 指標

- [x] 2.1 再発率（指摘・同一エラー）を実装する。
- [x] 2.2 成功率、テスト成功率、手戻り、修正時間を実装する。
- [x] 2.3 トークン、コスト、Skill適用成功率を実装する。
- [x] 2.4 不適切知識生成率、誤学習率、不適切一般化率、適切Skill生成率、Skill更新改善率を実装する。
- [x] 2.5 他リポジトリ転用とクライアント間共有効果を実装する。

## 3. 採点

- [x] 3.1 ブラインド採点用のエクスポートを実装する。
- [x] 3.2 採点者間の不一致を記録・協議する仕組みを実装する。
- [x] 3.3 自動テストと人手判定の差を保存する。

## 4. 報告

- [x] 4.1 JSON/Markdownレポーターを実装する（分散・信頼区間含む）。（`src/eval/learning-report.ts`: `renderJsonReport` / `renderMarkdownReport`、集計の成功率SD・誤学習SD・Wilson区間、比較の95%CI・差のSD・MDE）
- [x] 4.2 失敗ケースのケーススタディを出力する。（`extractFailureCaseStudies`、Markdownの失敗ケーススタディ節）
- [x] 4.3 有意差がない場合に「改善した」と主張しない集計ルールを実装する。

## 5. 検証

- [x] 5.1 P0では A〜C、P1では A〜G2 を同一タスクで実行できる。（`conditionsForSuite` / `resolveConditions`、tests/unit/learning-harness.test.ts）
- [x] 5.2 統計解析（対応差、ブートストラップCI、効果量、多重比較補正、MDE、Wilson区間）を実装する。（`src/eval/learning.ts`: `bootstrapCi` / `holmBonferroni` / `wilsonInterval` / `ConditionComparison.mde`、共通ユーティリティは `src/eval/stats.ts`）
- [x] 5.3 `openspec validate implement-learning-benchmark --strict`。
