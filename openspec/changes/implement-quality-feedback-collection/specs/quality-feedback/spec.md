## ADDED Requirements

### Requirement: 診断は読み取り専用で収集する
`QFL-101` 診断はBiome、tsc、Vitest、build、CIログ、レビュー、Gitフック、クライアントから読み取り専用で収集しなければならず（SHALL）、ツールの設定を変更してはならない（SHALL NOT）。

#### Scenario: 設定は不変
- **WHEN** 診断を収集する
- **THEN** `biome.json`、`tsconfig.json`、`vitest.config.*`、`.lefthook.yml` は変更されない

#### Scenario: ツール未導入
- **WHEN** ある診断源が存在しない
- **THEN** その源はスキップされ、他は継続する

### Requirement: 診断は共通形式へ正規化される
`QFL-110` 各診断は `DiagnosticEnvelope`（source、ruleId、code、severity、message、file、range、fingerprint、fix、verification、occurrence、recurrence、classification）へ正規化しなければならない（SHALL）。

#### Scenario: Biome
- **WHEN** BiomeがJSONで違反を出す
- **THEN** ruleId、severity、file、range、修正可否が保存される

#### Scenario: TypeScript
- **WHEN** tscが TS2345 を出す
- **THEN** code、file、行、メッセージが保存される

#### Scenario: 未知のソース
- **WHEN** 未知の診断源がある
- **THEN** `source=unknown` として保存し、捨てない

### Requirement: Fingerprintで重複を排除し再発を追跡する
`QFL-111` fingerprintは source、ruleId、code、正規化メッセージ、正規化ファイルから決定的に計算しなければならず（SHALL）、同一fingerprintは1レコードに集約して発生回数・初回/最終時刻・セッションを記録しなければならない（SHALL）。

#### Scenario: 行番号の移動
- **WHEN** 同じ問題が別の行へ移動する
- **THEN** 同一fingerprintとして集約され、位置は最新として更新される

#### Scenario: 再発
- **WHEN** 修正後に同じ診断が再び出る
- **THEN** 再発として記録され、回数が増える

### Requirement: メッセージ正規化は可変部分を除去する
`QFL-112` メッセージ正規化は、パス、数値、一時ディレクトリをプレースホルダへ置換しなければならない（SHALL）。

#### Scenario: 一時パス
- **WHEN** メッセージに `/tmp/xyz123/file.ts` が含まれる
- **THEN** `<path>/file.ts` のような安定した形へ正規化される

### Requirement: 学習価値で分類する
`QFL-120` 診断は format-only、mechanical-lint、semantic-lint、type-error、test-failure、build-failure、review-comment、security、flaky に分類しなければならない（SHALL）。format-onlyとmechanical-lintは知識化してはならない（SHALL NOT）。

#### Scenario: フォーマットのみ
- **WHEN** 空白のみのBiome違反が発生する
- **THEN** 知識レコードは生成されず、統計のみ記録される

#### Scenario: 意味的Lintの再発
- **WHEN** `noExplicitAny` が5回以上再発する
- **THEN** Lesson と Quality Rule Candidate が候補になる

#### Scenario: セキュリティ
- **WHEN** 秘密混入や危険APIが検出される
- **THEN** 即時警告と候補化が行われ、設定変更は人間承認に回る

#### Scenario: 揺らぐテスト
- **WHEN** 同一条件でテスト結果が揺れる
- **THEN** flakyとして保留し、統計が十分になるまで知識化しない

### Requirement: 閾値と即時化の規則
`QFL-121` 同一fingerprint（または検証済みの共通原因）の診断が「5回以上」かつ「3セッション以上」を満たした場合に候補化し（SHALL）、セキュリティまたはデータ損失に関わる場合は1回でも即時候補化しなければならない（SHALL）。

#### Scenario: 1回限りの通常失敗
- **WHEN** 1回だけ通常の型エラーが出る
- **THEN** 候補化されない

### Requirement: 再検証を記録する
`QFL-130` 修正が存在する場合、サンドボックス/作業コピーで適用し（SHALL）、再検証の結果を根拠として保存しなければならない（SHALL）。自動修正を無条件にGitへコミットしてはならない（SHALL NOT）。

#### Scenario: 修正の適用
- **WHEN** 自動修正が可能である
- **THEN** 作業コピーで適用し、再テストの結果を記録する

#### Scenario: 再検証の失敗
- **WHEN** 修正後に再検証が失敗する
- **THEN** 候補の根拠は「失敗」として記録され、成功として扱わない

### Requirement: 品質設定は学習から変更できない
`QFL-140` 学習エンジンは `biome.json`、`.lefthook.yml`、`tsconfig.json`、`vitest.config.*`、`.git/hooks/*` を直接変更してはならない（SHALL NOT）。Quality Rule Candidate は知識として保存し、設定変更は人間承認（R2）と別PRで行わなければならない（SHALL）。

#### Scenario: ルールの有効化
- **WHEN** 品質ルール候補が承認される
- **THEN** 設定変更は別の変更として提案され、人間が承認する

#### Scenario: 学習からの設定書込
- **WHEN** 学習プロセスが設定ファイルを書き換えようとする
- **THEN** 拒否され、監査記録が残る
