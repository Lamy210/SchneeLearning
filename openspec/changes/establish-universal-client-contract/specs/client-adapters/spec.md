## ADDED Requirements

### Requirement: クライアントアダプターは単一の契約を実装する
`CLNT-UC-001` 各クライアントアダプターは `ClientAdapter`、`EventCollector`、`SessionAdapter`、`SkillAdapter`、`ContextProvider`、`FeedbackProvider`、`CapabilityDiscovery`、`ModelProvider` を実装しなければならない（SHALL）。コアはこれらのインターフェースのみに依存しなければならない（SHALL）。

#### Scenario: アダプターの適合
- **WHEN** Claude Code と OpenCode のアダプターをロードする
- **THEN** 両方が同一のインターフェース適合テストを通過する

#### Scenario: コアはクライアントコードをimportしない
- **WHEN** 依存検査を実行する
- **THEN** `src/learning`、`src/retrieval`、`src/skill` が `src/connect/*` をimportしない

### Requirement: 能力を検出し、未対応機能は縮退する
`CLNT-UC-002` アダプターは対応するフック、イベント、Skills、MCP、セッションイベント、モデルアクセスを報告しなければならない（SHALL）。機能が欠ける、またはバージョンが未知の場合は、システムは安全に縮退しなければならない（SHALL）。

#### Scenario: 未知のクライアントバージョン
- **WHEN** クライアントのバージョンが互換マトリクスの範囲外である
- **THEN** アダプターは基本の収集・検索を有効にし、高度な機能が無効であることを警告する

#### Scenario: 機能の欠落
- **WHEN** クライアントがコンパクションイベントを持たない
- **THEN** セッションチェックポイントは idle/終了トリガーへフォールバックし、失敗しない

### Requirement: フックハンドラは短命である
`CLNT-UC-003` クライアントのフック/プラグインハンドラは、イベント書込とジョブ登録によってタイムアウト内に完了しなければならない（SHALL）。外部LLMや長時間の学習を呼び出してはならない（SHALL NOT）。

#### Scenario: 重い学習
- **WHEN** フックが学習をトリガーする
- **THEN** フックは登録後に戻り、学習はワーカーで実行される

#### Scenario: ストレージのロック
- **WHEN** SQLiteが短時間ロックされる
- **THEN** ハンドラは予算内でリトライし、その後はクライアントを落とさず非ブロッキングエラーを報告する

### Requirement: クライアント認証情報にアクセスしない
`CLNT-UC-004` どのアダプターも、クライアントの認証情報、トークン、Cookie、認証ファイルを読み取り・保存・記録・転送してはならない（SHALL NOT）。

#### Scenario: コードレビューと静的検査
- **WHEN** アダプターのソースを認証情報アクセス経路について走査する
- **THEN** 経路は見つからず、テストスイートは実在の認証ファイルを読まない

### Requirement: モデルアクセスは任意かつ同意ベース
`CLNT-UC-005` `ModelProvider` は、ホストモデルも外部モデルも利用できない場合 `none` を報告しなければならない（SHALL）。文書化されたホスト機構（対応している場合のMCP sampling等）のみを使い、認証情報を抽出してはならない（SHALL NOT）。

#### Scenario: モデルが利用できない
- **WHEN** sampling も外部APIも設定されていない
- **THEN** `kind = "none"` となり、ヒューリスティック学習が継続する

#### Scenario: 外部APIを設定
- **WHEN** ユーザーがOpenAI互換エンドポイントを設定する
- **THEN** 分類検査後、予算上限と利用記録付きでのみ送信される

### Requirement: クライアントイベントは共通イベントモデルへ正規化される
`CLNT-UC-006` アダプター固有の名前・フィールドは `LearningEvent` へ変換しなければならず（SHALL）、コアへ漏らしてはならない（SHALL NOT）。

#### Scenario: 等価なイベント
- **WHEN** Claude Code の `PostToolUse` と OpenCode の `tool.execute.after` が同じツール呼び出しを報告する
- **THEN** どちらも同じイベント種別・ペイロード形状へ正規化される（クライアント情報は `source` のみ）

#### Scenario: 未知のペイロード
- **WHEN** クライアントが未知のフィールドを追加する
- **THEN** 拡張フィールドとして保存され、正規化は壊れない

### Requirement: ゴールデンイベント付きのアダプター適合キット
`CLNT-UC-007` プロジェクトは、モックアダプター、クライアントイベントのゴールデンフィクスチャ、共有テストスイートからなる適合キットを提供しなければならず（SHALL）、すべてのアダプター（Claude Code、OpenCode、Codex、Paperclip、将来のもの）はこれを通過しなければならない（SHALL）。

#### Scenario: 新しいアダプター
- **WHEN** 新しいクライアントアダプターを実装する
- **THEN** 既存アダプターと同じ適合スイートに合格する

#### Scenario: ゴールデン等価性
- **WHEN** 等価なClaude CodeとOpenCodeのイベントを再生する
- **THEN** 同一の `LearningEvent` に正規化される（クライアント情報は `source` のみ）

### Requirement: すべての入口が解決済みPrincipalを認可する
`CLNT-UC-008` 検索、イベント登録、承認、失効、Skill取得、エクスポート、同期は、`Principal`（human/agent/service）を解決し、`ScopeGrant` と `Role` を検査しなければならない（SHALL）。クライアントが申告したスコープのみを信頼してはならない（SHALL NOT）。Principalの認証は `docs/specifications/data-contracts.md` §2 に従わなければならない（SHALL）: OSユーザーIDはローカル操作者の識別のみ、エージェント/サービスは署名付き委任トークンを要求し、自己申告ロール・期限切れgrant・委任元の権限を超えるgrantは拒否する。R2承認は、エージェント実行環境から鍵に到達できない `ApprovalBroker` が発行する `HumanApprovalProof` を必須とし、非対話CLI操作を人間承認として扱ってはならない（SHALL NOT）。

#### Scenario: 自己申告の人間を拒否
- **WHEN** エージェントが署名付き委任なしに `type: "human"` と承認者ロールを提出する
- **THEN** Principalは拒否され、試行が監査される

#### Scenario: 期限切れgrant
- **WHEN** 実効期限（`min(principal, grant)`）を過ぎている
- **THEN** 操作は拒否される

#### Scenario: 非対話の承認
- **WHEN** エージェントがCLIを非対話で実行してR2承認を試みる
- **THEN** ブローカーの人間確認証明がないため拒否される
