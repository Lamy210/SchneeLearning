## ADDED Requirements

### Requirement: 評価データセットの形式
`RB-101` 評価ケースは、ID、カテゴリ、split（dev/test）、クエリ、クエリ言語、意図、実行主体（principal）と付与スコープ、スコープ、期待結果（relevant文書とgrade、noAnswer、適用Skill）、出所を持つJSONLでなければならない（SHALL）。コーパス文書は、内容、言語、スコープ、有効性、権限、重複代表、矛盾先を持つ（SHALL）。

#### Scenario: スキーマ検証
- **WHEN** ケースファイルを読み込む
- **THEN** 必須フィールドが検証され、不正なら明確なエラーになる

#### Scenario: grade
- **WHEN** 正解文書を設定する
- **THEN** 0〜3のgradeを持ち、2以上をrelevantとして扱う

### Requirement: 8分類と件数目標
`RB-102` データセットは8分類を持ち（SHALL）、最終目標800件（各100件）とP0縮小版を区別しなければならない（SHALL）。

#### Scenario: P0-mini
- **WHEN** `suite: "p0-mini"` で実行する
- **THEN** 各分類の少数ケースで構成され、最終800件と数値比較しないと明示される

#### Scenario: 分類の網羅
- **WHEN** 最終データセットを検証する
- **THEN** 8分類すべてが存在する

### Requirement: 指標の定義
`RB-103` 評価は、Precision@K、Recall@K、MRR、nDCG@K、Hit Rate@K、No-answer Accuracy、False Positive Rate、Skill Routing Accuracy、Unauthorized Retrieval Rate、Revoked Knowledge Retrieval Rate、Invalid Knowledge Retrieval Rate（superseded/expired/quarantined）、Duplicate Retrieval Rate、レイテンシp50/p95/p99、メモリピーク、CPU時間、索引容量、索引更新時間、コンテキストトークン数を計算しなければならない（SHALL）。

#### Scenario: 平均指標
- **WHEN** 全クエリを実行する
- **THEN** 各指標の平均（レイテンシは分位点）と信頼区間が出力される

#### Scenario: 権限違反
- **WHEN** `authorized=false` の文書が結果に含まれる
- **THEN** Unauthorized Retrieval Rate > 0 となり、実行は不合格になる

#### Scenario: 失効混入
- **WHEN** `validity=revoked` の文書が結果に含まれる
- **THEN** Revoked Knowledge Retrieval Rate > 0 となり、実行は不合格になる

#### Scenario: その他の無効知識
- **WHEN** `validity` が superseded/expired/quarantined の文書が結果に含まれる
- **THEN** Invalid Knowledge Retrieval Rate > 0 となり、実行は不合格になる

### Requirement: 比較条件を統一する
`RB-104` 比較対象は同一コーパス、同一ケース、同一K、同一マシン、同一ウォームアップで実行しなければならない（SHALL）。repo-lessons等のOSSは独立環境で実行し、バージョン/SHAを記録しなければならない（SHALL）。

#### Scenario: ベースライン
- **WHEN** BM25のみを実行する
- **THEN** 同じデータと環境で、完全パイプラインと比較可能な結果が得られる

#### Scenario: パラメータの固定
- **WHEN** test split を実行する
- **THEN** devで調整済みの重みが固定され、変更されない

### Requirement: dev/test分離と過適合防止
`RB-105` ケースはdevとtestに分離し（SHALL）、testは調整に使ってはならず（SHALL NOT）、変更には理由と版管理を要求しなければならない（SHALL）。

#### Scenario: testの改変
- **WHEN** testケースを変更する
- **THEN** 変更理由が記録され、比較結果には新しい版として出力される

### Requirement: 再現性の記録
`RB-106` 各実行は、端末、OS、CPU、RAM、ストレージ、Node/Bun、SQLite版、モデル、データセットハッシュ、検索設定ハッシュを記録しなければならない（SHALL）。

#### Scenario: 結果の再現
- **WHEN** 同じ設定とデータで再実行する
- **THEN** 指標が同一（乱数シード固定）になる

#### Scenario: 環境差
- **WHEN** 異なるマシンで実行する
- **THEN** 環境情報が併記され、数値を単純比較しないよう警告される

### Requirement: 性能評価シナリオ
`RB-107` 評価は100、1,000、10,000、100,000（必要時1,000,000）件で、並列検索、学習による索引更新中、複数セッション、オフライン、低メモリーの各シナリオを測定しなければならない（SHALL）。

#### Scenario: 10,000件
- **WHEN** 10,000件のコーパスで単一クエリを測定する
- **THEN** p50/p95/p99が記録され、暫定目標（p95 200ms）と比較される

#### Scenario: 並列
- **WHEN** 10並列で検索する
- **THEN** エラーがなく、劣化率が記録される

### Requirement: 結果を保存・比較する
`RB-108` 結果はJSONとMarkdownで保存し（SHALL）、設定ハッシュとデータセットハッシュを含め（SHALL）、失敗ケース一覧を出さなければならない（SHALL）。

#### Scenario: 失敗ケース
- **WHEN** Hit Rateが低い
- **THEN** 失敗したケースのID、クエリ、期待、実際が出力される

### Requirement: Statistical analysis of comparisons
`RB-109` Comparisons SHALL use paired per-query analysis and SHALL report bootstrap confidence intervals, effect sizes, a multiple-comparison correction, and the minimum detectable effect.

#### Scenario: Paired comparison
- **WHEN** two configurations are compared on the same queries
- **THEN** per-query differences, a 95% bootstrap CI, and an effect size are reported

#### Scenario: Multiple categories
- **WHEN** eight categories are compared
- **THEN** Holm-Bonferroni correction is applied within the family and the method is reported

#### Scenario: Small suite
- **WHEN** the P0-mini suite is used
- **THEN** results are reported with effect sizes and CIs, and no claim of improvement is made from p-values alone
