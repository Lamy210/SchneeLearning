## ADDED Requirements

### Requirement: Claude CodeのHookイベントを収集イベントへ対応付ける
`CLNT-CC-010` Claude Codeアダプターは、公式に文書化されたHookイベントを `LearningEvent` へ対応付けなければならない（SHALL）。対応表は `docs/specifications/client-adapters.md` に従う。

#### Scenario: プロンプト送信
- **WHEN** `UserPromptSubmit` が発火する
- **THEN** `prompt.submitted` イベントが保存される

#### Scenario: ツール失敗
- **WHEN** `PostToolUseFailure` が発火する
- **THEN** `tool.failed` イベントが保存される

#### Scenario: コンパクション
- **WHEN** `PreCompact` / `PostCompact` が発火する
- **THEN** 対応するチェックポイントジョブが登録される

#### Scenario: 未知のイベント
- **WHEN** クライアントが新しいHookイベントを追加する
- **THEN** アダプターは警告し、無視して他の収集を継続する

### Requirement: フックは短命でネットワークを使わない
`CLNT-CC-011` フックハンドラはイベントとジョブの登録のみを行い（SHALL）、外部LLM・ネットワーク呼び出しを行ってはならず（SHALL NOT）、設定されたタイムアウト内に終了しなければならない（SHALL）。

#### Scenario: タイムアウト
- **WHEN** フックがタイムアウトする
- **THEN** クライアントは継続し、未処理イベントは次回に再投入できる

#### Scenario: ロック競合
- **WHEN** SQLiteがロックされている
- **THEN** 予算内でリトライし、失敗してもクライアントをブロックしない

### Requirement: Pluginとして既存設定を尊重する
`CLNT-CC-012` Pluginの導入はユーザーの明示操作によるべきで（SHOULD）、既存の `.claude/settings.json`、フック、Skillsを無断で上書きしてはならない（SHALL NOT）。

#### Scenario: 既存フック
- **WHEN** 同等の `UserPromptSubmit` フックが既に登録されている
- **THEN** 重複を警告し、統合方法を提示して確認を求める

#### Scenario: インストール
- **WHEN** プラグインを導入する
- **THEN** 変更内容がプレビューされ、同意後に適用される

### Requirement: Claude CodeはActiveなSkillのみをエクスポートする
`CLNT-CC-013` Skill配布は管理型MCPロードを既定とし（SHALL）、`Active` かつ認可されたSkillのみを対象とし、マニフェストを付与しなければならない（SHALL）。`.claude/skills` へのネイティブエクスポートは互換モード（明示設定時のみ）とし、失効を強制できない場合は実行可能・高リスクSkillを自動エクスポートしてはならず（SHALL NOT）、未承認候補を置いてはならない（SHALL NOT）。

#### Scenario: 未承認候補
- **WHEN** `PendingApproval` のSkillがある
- **THEN** エクスポートされない

### Requirement: Claude CodeのMCP検索サーバー
`CLNT-CC-014` Claude CodeはSchneeLearningのMCPサーバー（stdio）へ接続でき（SHALL）、検索・知識参照のツールが権限と有効性を強制しなければならない（SHALL）。

#### Scenario: 権限外検索
- **WHEN** MCPツールで権限外スコープを検索する
- **THEN** 0件が返る

#### Scenario: 承認系ツール
- **WHEN** MCP経由で承認を試みる
- **THEN** 無認可の承認は公開されていないか拒否される

### Requirement: Claude Codeのバージョンと能力を検出する
`CLNT-CC-015` アダプターはクライアントのバージョンと利用可能な機能を検出し（SHALL）、未知の場合は基本機能のみで動作し警告しなければならない（SHALL）。

#### Scenario: 未知のバージョン
- **WHEN** 互換マトリクス外のバージョンである
- **THEN** 基本収集と検索のみ有効になり、警告が出る

### Requirement: Claude Codeの認証情報にアクセスしない
`CLNT-CC-016` アダプターはClaude Codeの認証情報、設定内のトークン、認証ファイルを読み取り・保存・転送してはならない（SHALL NOT）。

#### Scenario: 静的検査
- **WHEN** アダプターのソースを走査する
- **THEN** 認証情報アクセスの経路が存在しない

### Requirement: Claude Codeのフィクスチャ統合テスト
`CLNT-CC-017` Hook入力のフィクスチャを再生し、イベント→候補→承認→検索→SkillエクスポートまでのE2Eを検証しなければならない（SHALL）。

#### Scenario: E2E
- **WHEN** 一連のHookイベントを再生する
- **THEN** 期待されるイベントが保存され、検索可能な知識が生成される
