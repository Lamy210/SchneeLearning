## ADDED Requirements

### Requirement: コンパイルは承認済み知識のみを入力とする
`SKL-020` Skillコンパイラは `Active` の知識（Lesson、Procedure、Quality Rule Candidate等）のみを入力としなければならず（SHALL）、未承認・失効・保留の知識を使ってはならない（SHALL NOT）。

#### Scenario: 未承認の教訓
- **WHEN** `held` の候補からSkillをコンパイルしようとする
- **THEN** 拒否される

#### Scenario: 根拠の記録
- **WHEN** Skillが生成される
- **THEN** 元の知識ID、イベント、コミットが来歴に保存される

### Requirement: 生成は決定的テンプレートを優先する
`SKL-021` Skill生成は決定的テンプレートを第一とし（SHALL）、LLMを使う場合はスキーマ検証と機密分類を通過した出力のみを採用しなければならない（SHALL）。

#### Scenario: LLM無効
- **WHEN** LLMが未設定である
- **THEN** テンプレートベースのSkill候補が生成される

#### Scenario: 不正なLLM出力
- **WHEN** LLM出力がスキーマに合わない
- **THEN** 破棄または再試行され、不正な内容は保存されない

### Requirement: バイリンガル生成は原文を保持する
`SKL-022` Skill本文の原文を保持し（SHALL）、翻訳は出所・信頼度付きの派生データとして保存し（SHALL）、翻訳によって適用範囲・権限・意味を変更してはならない（SHALL NOT）。

#### Scenario: 日本語の原文に英語訳
- **WHEN** 日本語のSkillに英語訳を付ける
- **THEN** 原文と訳の両方が保存され、訳が出所付きで参照される

#### Scenario: 訳のみの編集
- **WHEN** 訳を編集する
- **THEN** 原文は変更されない

### Requirement: 有効化前に評価する
`SKL-023` Skill候補は、適用タスクの成功率、非適用タスクへの誤適用、回帰を評価しなければならず（SHALL）、評価結果を承認の根拠として保存しなければならない（SHALL）。

#### Scenario: 誤適用
- **WHEN** Skillが非適用タスクに適用され失敗する
- **THEN** 評価は誤適用として記録し、承認をブロックする

#### Scenario: 回帰
- **WHEN** 既存の合格タスクが失敗する
- **THEN** 回帰として記録される

### Requirement: 進化は新バージョンとして承認を要する
`SKL-024` 更新・統合は既存バージョンを上書きせず新バージョンを作成しなければならず（SHALL）、ライフサイクルと承認を経て初めて `Active` にならなければならない（SHALL）。自動で `Active` にしてはならない（SHALL NOT）。

#### Scenario: 統合
- **WHEN** 類似する2つのSkillを統合する
- **THEN** 新バージョンが作られ、旧版は `Superseded` になる

#### Scenario: 自動昇格の禁止
- **WHEN** 進化ジョブが完了する
- **THEN** Skillは `PendingApproval` に留まる

### Requirement: ロールバックは新バージョンである
`SKL-025` ロールバックは過去の承認済み内容から新しいバージョンを作成しなければならず（SHALL）、`Revoked` や `Superseded` のレコードを直接再活性化してはならない（SHALL NOT）。

#### Scenario: 以前の版へ戻す
- **WHEN** 現在の版を前の内容に戻す
- **THEN** 新バージョンが作られ、理由と承認者が履歴に残る

### Requirement: 進化の効果を測定する
`SKL-026` Skillの利用回数、適用後の成功率、更新前後の比較を記録しなければならない（SHALL）。

#### Scenario: 更新の前後比較
- **WHEN** Skillを更新する
- **THEN** 更新前後の成功率が同じ指標で比較可能に記録される
