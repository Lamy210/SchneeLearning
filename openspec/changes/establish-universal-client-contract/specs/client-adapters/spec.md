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

### Requirement: Adapter conformance kit with golden events
`CLNT-UC-007` The project SHALL provide a conformance kit containing a mock adapter, golden client-event fixtures, and a shared test suite; every adapter (Claude Code, OpenCode, Codex, Paperclip, future) SHALL pass it.

#### Scenario: New adapter
- **WHEN** a new client adapter is implemented
- **THEN** it passes the same conformance suite as existing adapters

#### Scenario: Golden equivalence
- **WHEN** equivalent Claude Code and OpenCode events are replayed
- **THEN** they normalize to the same `LearningEvent` (client metadata only in `source`)

### Requirement: Every entry point authorizes a resolved principal
`CLNT-UC-008` Search, event ingest, approval, revocation, skill fetch, export, and sync SHALL resolve a `Principal` (human/agent/service) and check `ScopeGrant` and `Role`; a client-declared scope alone SHALL NOT be trusted. Principal authentication SHALL follow `docs/specifications/data-contracts.md` §2: humans from the OS session, agents/services from a signed delegation token; self-declared roles, expired grants, or grants outside the delegator's authority SHALL be rejected.

#### Scenario: Unauthorized search
- **WHEN** an agent requests another organization's scope without a grant
- **THEN** the request is rejected and audited

#### Scenario: Delegated agent expires
- **WHEN** a delegated principal's grant expires
- **THEN** further operations are rejected

#### Scenario: Approval without role
- **WHEN** a principal without an approver role attempts R2 approval
- **THEN** it is rejected

#### Scenario: Self-declared human is rejected
- **WHEN** an agent submits an event with `type: "human"` and an approver role but no signed delegation
- **THEN** the principal is rejected and the attempt is audited

#### Scenario: Expired grant
- **WHEN** the effective expiry (`min(principal, grant)`) has passed
- **THEN** the operation is denied
