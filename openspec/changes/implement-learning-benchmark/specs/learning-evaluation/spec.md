## ADDED Requirements

### Requirement: タスクハーネスは条件を固定する
`LB-101` 評価は、同一タスク、同一リポジトリ状態、同一シードで条件A〜G2を実行しなければならず（SHALL）、評価実行モデル（`evaluationModel`）と学習・生成モデル（`generationModel`）を別フィールドで記録して両方を条件間で固定しなければならない（SHALL）。固定できない場合は因子として分散分析に含める（SHALL）。

#### Scenario: 条件間の公平性
- **WHEN** 条件AとG2を比較する
- **THEN** 評価モデル・生成モデル・初期状態が同一であり、違いは学習機能のみである

#### Scenario: 非決定的なモデル
- **WHEN** 同じ条件を複数回実行する
- **THEN** 平均・分散・試行回数が記録される

### Requirement: 8つの条件を提供する
`LB-102` ハーネスは、A（学習なし）、B（Lessonのみ）、C（Lesson+Memory）、D（Skill自動生成・未Active）、E（検証・承認・Active化）、F（Skill進化）、G1（F + 日英検索）、G2（G1 + クライアント間共有 = 完全）を実行できなければならない（SHALL）。各条件の操作定義を記録し、Gの複合効果はG1/G2のアブレーションで分離する（SHALL）。

#### Scenario: 全条件の実行
- **WHEN** `--conditions A,B,C,D,E,F,G1,G2` を指定する
- **THEN** 同一タスクセットで8条件が実行される

### Requirement: 必須指標を計算する
`LB-103` ハーネスは、指摘再発率、同一エラー再発率、Skill適用成功率、テスト成功率、手戻り回数、修正時間、トークン、コスト、不適切知識生成率、誤学習率、不適切一般化率、適切Skill生成率、Skill更新改善率、他リポジトリ転用精度、クライアント間共有効果を計算しなければならない（SHALL）。

#### Scenario: 誤学習
- **WHEN** 誤った知識が適用され結果が悪化する
- **THEN** 誤学習率に計上され、成功率が改善していても不合格要因になりうる

#### Scenario: コスト
- **WHEN** 条件BとG2を比較する
- **THEN** トークンと概算コストが成功タスクあたりで報告される

### Requirement: 採点はブラインドで行う
`LB-104` 人手採点は条件名を隠して行い（SHALL）、複数の独立採点者と不一致の協議を要求しなければならない（SHALL）。

#### Scenario: 採点の不一致
- **WHEN** 二人の採点が異なる
- **THEN** 不一致が記録され、協議で解決される

#### Scenario: 自動と人手の差
- **WHEN** 自動テストと人手判定が異なる
- **THEN** 両方が記録される

### Requirement: データの分離と汚染防止
`LB-105` 評価タスクは調整用と最終用に分離し（SHALL）、評価内容を学習データへ流してはならない（SHALL NOT）。

#### Scenario: リーク検査
- **WHEN** 評価前に学習データを走査する
- **THEN** 評価タスクの内容が含まれないことが確認される

### Requirement: クライアント間の共有効果を測る
`LB-106` ハーネスは、Claude Codeで学習しOpenCodeで適用するペア条件を実行できなければならない（SHALL）。

#### Scenario: ペア比較
- **WHEN** クライアント間共有あり/なしを比較する
- **THEN** 成功率または手戻りの差が報告される

### Requirement: 結果を再現可能に報告する
`LB-107` 結果はJSONとMarkdownで保存し（SHALL）、タスク、条件、試行、指標、モデル、設定、環境、人手採点を含めなければならない（SHALL）。

#### Scenario: ケーススタディ
- **WHEN** タスクが失敗する
- **THEN** 学習内容、適用、結果、考えられる原因が記録される

### Requirement: Learning comparisons are statistically analyzed
`LB-108` Condition comparisons SHALL report paired per-task differences, bootstrap confidence intervals, effect sizes, multiple-comparison correction, minimum detectable effect, and Wilson intervals for false-learning rates.

#### Scenario: Improvement claim
- **WHEN** a condition improves success rate
- **THEN** the claim requires the lower CI bound above zero for success and a reported false-learning rate

#### Scenario: Underpowered run
- **WHEN** the number of trials is too small to detect the expected effect
- **THEN** the report says "inconclusive", not "no effect"
