## ADDED Requirements

### Requirement: OpenCodeのPluginフックを対応付ける
`CLNT-OC-020` OpenCodeアダプターは、利用可能なバージョンの公式Pluginフックを `LearningEvent` へ対応付けなければならない（SHALL）。対応表は `docs/specifications/client-adapters.md` に従う。

#### Scenario: プロンプト
- **WHEN** `chat.message` が発火する
- **THEN** `prompt.submitted` が保存される

#### Scenario: ツール結果
- **WHEN** `tool.execute.after` が完了する
- **THEN** `tool.completed` または `tool.failed` が保存される

#### Scenario: コンパクション
- **WHEN** `experimental.session.compacting` または `session.compacted` イベントが発生する
- **THEN** チェックポイントジョブが登録される

#### Scenario: V1/V2の差異
- **WHEN** 新しいバージョンでフック名が変わる
- **THEN** バージョン検出に応じて利用可能なフックのみ登録され、他は縮退する

### Requirement: セッションイベントを購読する
`CLNT-OC-021` プラグインはイベントバスを購読し（SHALL）、session.created、session.idle、session.compacted、session.error、file.edited、permission.asked/replied を学習イベントへ変換しなければならない（SHALL）。

#### Scenario: アイドル
- **WHEN** `session.idle` が発火する
- **THEN** 軽量チェックポイントジョブが登録される

#### Scenario: エラー
- **WHEN** `session.error` が発火する
- **THEN** エラーイベントが保存され、セッションは継続できる

#### Scenario: 未知のイベント
- **WHEN** 未知のイベント種別が届く
- **THEN** 無視して記録し、処理を止めない

### Requirement: Pluginは短命でネットワークを使わない
`CLNT-OC-022` プラグインハンドラはイベントとジョブの登録のみを行わなければならず（SHALL）、外部LLM・ネットワーク呼び出しをしてはならない（SHALL NOT）。

#### Scenario: 重い処理
- **WHEN** 学習が必要になる
- **THEN** 登録のみを行い、ワーカーが処理する

#### Scenario: 例外
- **WHEN** ハンドラ内で例外が発生する
- **THEN** クライアントを壊さず、エラーをログに記録して継続する

### Requirement: 権限設定を無断変更しない
`CLNT-OC-023` アダプターは OpenCode の permission 設定（`skill` を含む）を無断で変更してはならず（SHALL NOT）、クライアントの許可・拒否・確認の判断を尊重しなければならない（SHALL）。

#### Scenario: 権限の変更要求
- **WHEN** インストール時に権限設定の変更が必要になる
- **THEN** 差分を提示し、ユーザーの同意を得る

#### Scenario: 拒否されたSkill
- **WHEN** クライアントがSkillのロードを拒否する
- **THEN** SchneeLearningは再試行や迂回を行わない

### Requirement: セッションデータは読み取り専用で扱う
`CLNT-OC-024` OpenCodeのセッションDB（`opencode.db`）を直接変更してはならない（SHALL NOT）。取込は公式のエクスポート等の文書化された手段を使わなければならない（SHALL）。

#### Scenario: 履歴の取込
- **WHEN** 過去セッションを取り込む
- **THEN** 公式手段でエクスポートしたデータのみを使い、DBは変更しない

#### Scenario: 未対応形式
- **WHEN** 公式手段がない
- **THEN** 取込を「未対応」と報告し、非公開形式への依存を強行しない

### Requirement: OpenCodeはActiveなSkillのみをエクスポートする
`CLNT-OC-025` Skill配布は管理型MCPロードを既定とし（SHALL）、`Active` かつ認可されたSkillのみを対象とし、マニフェストを付与しなければならない（SHALL）。`.opencode/skills` へのネイティブエクスポートは互換モード（明示設定時のみ）とし、失効を強制できない場合は実行可能・高リスクSkillを自動エクスポートしてはならず（SHALL NOT）、未承認候補を置いてはならない（SHALL NOT）。

#### Scenario: 未承認
- **WHEN** 候補状態のSkillがある
- **THEN** エクスポートされない

### Requirement: OpenCodeのMCP検索サーバー
`CLNT-OC-026` OpenCodeはSchneeLearningのMCPサーバーへ接続できなければならず（SHALL）、検索ツールは権限と有効性を強制しなければならない（SHALL）。

#### Scenario: 失効知識
- **WHEN** MCP検索で失効知識が対象になる
- **THEN** 結果に含まれない

### Requirement: OpenCodeのバージョンと能力を検出する
`CLNT-OC-027` アダプターはOpenCodeのバージョンとV1/V2のフック差異を検出し（SHALL）、未知の場合は基本機能のみで動作し警告しなければならない（SHALL）。

#### Scenario: 未知のバージョン
- **WHEN** 互換マトリクス外である
- **THEN** 基本収集と検索のみ有効になる

### Requirement: OpenCodeの認証情報にアクセスしない
`CLNT-OC-028` アダプターはOpenCodeの認証情報、`auth.json`、トークンを読み取り・保存・転送してはならない（SHALL NOT）。

#### Scenario: 静的検査
- **WHEN** アダプターのソースを走査する
- **THEN** 認証情報アクセスの経路が存在しない

### Requirement: プラグインハーネスで統合テストする
`CLNT-OC-029` 模擬フック入力のフィクスチャで、イベント→候補→承認→検索→SkillエクスポートのE2Eを検証しなければならない（SHALL）。

#### Scenario: E2E
- **WHEN** 一連のプラグインイベントを再生する
- **THEN** 期待するイベントが保存され、検索可能な知識が生成される
