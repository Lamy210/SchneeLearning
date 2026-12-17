## ADDED Requirements

### Requirement: Paperclip連携は任意である
`CLNT-PC-040` Paperclip統合は、MCPサーバーまたは制御プレーンが設定されている場合のみ有効化しなければならず（SHALL）、未設定時は完全に無効化してローカル機能を継続しなければならない（SHALL）。

#### Scenario: 未設定
- **WHEN** Paperclipが構成されていない
- **THEN** アダプターは `unavailable` を報告し、収集・検索・Skill管理は通常どおり動作する

#### Scenario: 接続済み
- **WHEN** MCPサーバーに接続できる
- **THEN** 利用可能な機能が CapabilityDiscovery で報告される

### Requirement: タスク文脈をスナップショットへ取り込む
`CLNT-PC-041` 割当、タスク説明、コメント、承認状態を読み取り（SHALL）、SessionSnapshotのコアへマッピングしなければならない（SHALL）。

#### Scenario: 割当の取り込み
- **WHEN** タスクの割当を取得する
- **THEN** タスク名、目的、未完了項目、決定事項がスナップショットに入る

#### Scenario: 権限外
- **WHEN** 権限のないタスクを読もうとする
- **THEN** 取得できず、エラーが記録される

### Requirement: 成果物の受け渡しは MCP 経由である
`CLNT-PC-042` タスク文書・成果物の受渡しは、MCPのリソース/ツールを通じて行わなければならず（SHALL）、ローカルファイルへの書込は設定された作業ディレクトリ内に限定しなければならない（SHALL）。

#### Scenario: 文書の取得
- **WHEN** タスク文書を取得する
- **THEN** MCPリソース経由で取得され、作業ディレクトリ外へ書き込まない

### Requirement: 制御プレーン操作は権限と承認に従う
`CLNT-PC-043` 完了報告・ブロッカー更新・コメント等の書込操作は、権限ある操作のみを実行し（SHALL）、SchneeLearningの承認・失効状態を変更してはならない（SHALL NOT）。

#### Scenario: 完了報告
- **WHEN** タスクを完了報告する
- **THEN** 許可された制御プレーン操作のみを行い、学習内容の承認を自動化しない

#### Scenario: 承認の偽装
- **WHEN** Paperclip経由でSkillの承認を試みる
- **THEN** 拒否される

### Requirement: 認証情報を扱わない
`CLNT-PC-044` アダプターはPaperclipや他のサービスの認証情報を読み取り・保存・ログ出力してはならない（SHALL NOT）。認証は環境変数または既存のクライアント機構に委ねる（SHALL）。

#### Scenario: ログ検査
- **WHEN** 接続ログを検査する
- **THEN** トークンや秘密が含まれない

### Requirement: モックサーバーで統合テストする
`CLNT-PC-045` MCPモックサーバーを使い、接続・読取・書込拒否・切断・未設定の各シナリオを検証しなければならない（SHALL）。

#### Scenario: 切断
- **WHEN** サーバーが途中で切断される
- **THEN** エラーを記録し、ローカル機能を継続する
