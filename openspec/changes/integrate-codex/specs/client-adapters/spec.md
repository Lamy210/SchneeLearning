## ADDED Requirements

### Requirement: Codexアダプターは共通契約を実装する
`CLNT-CX-030` Codexアダプターは `ClientAdapter` と8インターフェースを実装しなければならず（SHALL）、適合テストスイートを通過しなければならない（SHALL）。

#### Scenario: 適合
- **WHEN** Codexアダプターをロードする
- **THEN** Claude Code/OpenCodeと同じ適合テストに合格する

### Requirement: 公式の統合点のみを使う
`CLNT-CX-031` アダプターは Codex の公式で文書化された統合点（例: AGENTS.md、Skills、Plugin/Hookが提供される場合）のみを使用しなければならず（SHALL）、未文書の内部形式に依存してはならない（SHALL NOT）。

#### Scenario: 公式手段の欠如
- **WHEN** 必要なフックが公式に存在しない
- **THEN** CapabilityDiscovery が未対応と報告し、利用可能な収集のみで縮退する

#### Scenario: 非公開形式
- **WHEN** 内部セッションファイルのみが存在する
- **THEN** それを正本として読まず、未対応として報告する

### Requirement: イベントを収集し共通モデルへ正規化する
`CLNT-CX-032` 利用可能な公式イベント（プロンプト、ツール、停止、セッション）を収集し（SHALL）、`LearningEvent` へ正規化しなければならない（SHALL）。

#### Scenario: プロンプト
- **WHEN** プロンプトが送信される
- **THEN** `prompt.submitted` が保存される

#### Scenario: 未知のイベント
- **WHEN** 未知のイベントが届く
- **THEN** 無視して記録し、他の処理を止めない

### Requirement: CodexはActiveなSkillのみをエクスポートする
`CLNT-CX-033` CodexのSkillsディレクトリへのエクスポートは `Active` かつ認可されたSkillのみとし（SHALL）、マニフェストを付与し（SHALL）、既存のSkillや設定を無断で上書きしてはならない（SHALL NOT）。

#### Scenario: 既存Skill
- **WHEN** 同名の既存Skillがある
- **THEN** 上書きせず、確認を求める

### Requirement: CodexのMCPサーバー利用
`CLNT-CX-034` CodexはSchneeLearningのMCPサーバーへ接続でき（SHALL）、検索ツールは権限と有効性を強制しなければならない（SHALL）。

#### Scenario: 権限外検索
- **WHEN** MCPツールで権限外スコープを検索する
- **THEN** 0件が返る

### Requirement: Codexのバージョンと能力を検出する
`CLNT-CX-035` アダプターはCodexのバージョンと能力を検出し（SHALL）、未知の場合は基本機能のみで警告しなければならない（SHALL）。

#### Scenario: 未知のバージョン
- **WHEN** 互換マトリクス外である
- **THEN** 基本収集と検索のみ有効になる

### Requirement: Codexの認証情報にアクセスしない
`CLNT-CX-036` アダプターはCodexの認証情報、トークン、認証ファイルを読み取り・保存・転送してはならない（SHALL NOT）。

#### Scenario: 静的検査
- **WHEN** アダプターのソースを走査する
- **THEN** 認証情報アクセスの経路が存在しない

### Requirement: Codexのフィクスチャ統合テスト
`CLNT-CX-037` フィクスチャ入力の再生により、イベント→候補→承認→検索→SkillエクスポートのE2Eを検証しなければならない（SHALL）。

#### Scenario: E2E
- **WHEN** 一連のCodexイベントを再生する
- **THEN** 期待するイベントが保存され、検索可能な知識が生成される
