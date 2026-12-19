# クライアント連携仕様（SchneeConnect）

| 項目 | 値 |
| --- | --- |
| Status | Proposed |
| Version | 0.1 |
| Date | 2026-12-17 |
| Related | ADR-0009, ADR-0010, ADR-0024, ADR-0029 |
| Requirements | CLNT-001〜CLNT-0xx |

## 1. 目的

Claude CodeとOpenCodeをP0から同等のファーストクラスクライアントとして接続する。Codex は P1、Paperclip は P2 として同じ共通契約で接続する。クライアント固有のアダプターと共通学習コアを分離し、片方の変更が他方やコアを壊さない構造にする。

## 2. 共通契約

TypeScriptインターフェース（実装は `src/connect/contract/`）。すべて非同期・失敗隔離・冪等を前提とする。

```ts
interface ClientAdapter {
  readonly id: ClientId;                    // "claude-code" | "opencode" | "codex" | "paperclip"
  readonly version: string;
  capabilities(): Promise<CapabilitySet>;   // CapabilityDiscovery
  events: EventCollector;
  sessions: SessionAdapter;
  skills: SkillAdapter;
  context: ContextProvider;
  feedback: FeedbackProvider;
  models: ModelProvider;
}

interface EventCollector {
  /** 正規化前のクライアントイベントを返す。収集は軽量・非ブロッキング。 */
  normalize(raw: unknown): LearningEvent | null;
  /** イベントをローカルストアへ登録する。失敗してもクライアントを止めない。 */
  collect(event: LearningEvent): Promise<void>;
}

interface SessionAdapter {
  currentSession(): Promise<ClientSessionRef | null>;
  snapshotHints(): Promise<Partial<SessionSnapshot>>;
  listImportable(): Promise<ImportSource[]>;   // 同意後にのみ使用
}

interface SkillAdapter {
  /** Activeかつ権限内のSkillのみを公開する。 */
  listAvailable(scope: ScopeRef): Promise<SkillDescriptor[]>;
  /** クライアントのSkillsディレクトリへエクスポート（Activeのみ）。 */
  exportSkills(skills: SkillDescriptor[], target: ExportTarget): Promise<ExportResult>;
}

interface ContextProvider {
  /** フック等へ注入する。予算超過時は切り詰める。 */
  buildContext(query: ContextQuery): Promise<ContextPayload>;
}

interface FeedbackProvider {
  /** ツール・テスト・レビュー結果を診断イベントへ変換。 */
  collectFeedback(input: FeedbackInput): Promise<DiagnosticEnvelope[]>;
}

interface CapabilityDiscovery {
  discover(): Promise<CapabilitySet>;       // hooks, mcp, skills, sessions, modelAccess...
  requires(reason: string, minVersion?: string): CapabilityRequirement;
}

interface ModelProvider {
  /** ホストのモデルを許可された方法で利用する（sampling等）。資格情報は決して読まない。 */
  invoke(request: ModelRequest): Promise<ModelResponse>;
  readonly kind: "mcp-sampling" | "external-api" | "none";
}
```

`CapabilitySet` は `hooks: string[]`, `mcp: boolean`, `skills: boolean`, `sessionEvents: string[]`, `modelAccess: "none" | "sampling" | "external"` 等を持つ（実装時に確定）。

## 3. 共通原則

| ID | 要件 |
| --- | --- |
| CLNT-001 | クライアント固有コードはアダプター内に閉じ、コアは契約インターフェースのみに依存する。 |
| CLNT-002 | フック/プラグインハンドラは短命に保ち、学習処理を直接実行しない。イベントとジョブの登録のみ行う。 |
| CLNT-003 | 外部LLM・ネットワーク呼び出しをフック内で行わない。 |
| CLNT-004 | クライアントの認証情報・トークン・Cookieを読み取り・保存・転送しない。 |
| CLNT-005 | クライアントAPIが失敗・変更・不存在でも、収集・検索・CLIは縮退動作する。 |
| CLNT-006 | 対応バージョンは互換性マトリクスで管理し、未知バージョンは「基本機能のみ」として警告する。 |
| CLNT-007 | クライアント固有のイベント名・フィールドはアダプターで正規化し、コアに漏らさない。 |
| CLNT-008 | 収集するデータは最小限で、機密除去をクライアント境界で行う（多層防御の一層目）。 |
| CLNT-009 | 共通最小イベント集合を定義する: session.started/ended、prompt.submitted、tool.completed/failed、agent.response（`Stop` または idle 相当）、checkpoint。クライアントが欠くイベントは利用可能な代替で補い、欠落を記録する。 |
| CLNT-010 | 未知のイベント/フックは全クライアントで同一方針: 保存して記録し、学習では無視し、警告は `schnee doctor` に集約する。クライアントごとに挙動を変えない。 |
| CLNT-011 | 実行主体は `Principal`（human/agent/service）として解決し、`ScopeGrant` と `Role` により、検索・イベント登録・承認・失効・Skill取得・エクスポート・同期の全入口で認可する。クライアントが申告したスコープのみを信頼しない。OSユーザーIDは人間とAIを区別しないため、R2承認は独立した `ApprovalBroker` が発行する `HumanApprovalProof` を必須とし、非対話CLI操作を人間承認として扱わない。 |
| CLNT-012 | Skillの配布は管理型MCPロード（ロード時に失効・権限を強制）を既定とし、実行可能Skillはロード直前と実行直前に有効性・権限を再検証する。失効を強制できないクライアントには危険なSkillを自動エクスポートしない。 |

### 3.1 認証情報の範囲

「認証情報」を次の2種類に分ける。

| 種別 | 例 | 扱い |
| --- | --- | --- |
| クライアント所有の認証情報 | Claude Code / OpenCode の認証ファイル、トークン、Cookie、OAuth 状態 | 読取・保存・ログ出力・転送を禁止（CLNT-004）。静的検査の対象。 |
| ユーザー明示提供の連携資格情報 | 組織同期トークン、外部LLM APIキー、Paperclip接続トークン | 接続層のみで利用。環境変数等から取得し、平文で設定ファイル・Git・ログへ保存しない。利用時に監査に記録（値は記録しない）。 |

静的検査は「クライアント所有」を対象とし、連携資格情報はコードレビューとログ検査で管理する。

**イベント種別の対応**: `session.checkpoint.*` と `session.idle` は `LearningEvent` 種別ではなく、`SessionSnapshot.trigger` とジョブ種別で表現する。`permission.decision` はクライアントの権限イベントとしてメタデータに記録し、学習イベント種別ではない。

## 4. Claude Code アダプター

### 4.1 利用する公式機能（確認済み 2026-12-17、docs: code.claude.com）

- **Hooks**（`hooks/hooks.json` または設定ファイル）: `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `PostToolUseFailure`, `Stop`, `StopFailure`, `SubagentStart`, `SubagentStop`, `PreCompact`, `PostCompact`, `SessionEnd` 等。
- Hookハンドラ種別: `command`, `http`, `mcp_tool`, `prompt`, `agent`。
- **Plugins**: marketplace経由の導入、`hooks/hooks.json`、`${CLAUDE_PLUGIN_ROOT}`、`${CLAUDE_PROJECT_DIR}`。
- **Skills**: `SKILL.md` 形式（Agent Skills）。
- **MCP**: MCPサーバー接続。`schnee connect claude-mcp` がプロジェクトの `.mcp.json` の `mcpServers.schnee`（`command: "schnee"`, `args: ["mcp"]`）をプレビューし、`--write` で追記する。既存の `mcpServers.*` と他のキー、既存の `schnee` エントリは上書きせず、クライアント設定の変更はプレビューと明示的な同意を必須とする。
- **設定**: `~/.claude/settings.json`, `.claude/settings.json`, `.claude/settings.local.json`, 管理ポリシー。

### 4.2 マッピング

| Schneeイベント | Claude Codeイベント | 備考 |
| --- | --- | --- |
| `session.started` | `SessionStart` | source: startup/resume/clear/compact/fork |
| `prompt.submitted` | `UserPromptSubmit` | 標準出力でコンテキスト追加可 |
| `tool.completed` | `PostToolUse` | 成功 |
| `tool.failed` | `PostToolUseFailure` | 失敗 |
| `agent.response` | `Stop` | 応答完了 |
| `session.checkpoint.preCompact` | `PreCompact` | 圧縮前 |
| `session.checkpoint.postCompact` | `PostCompact` | 圧縮後 |
| `session.ended` | `SessionEnd` | reason |
| `subagent.result` | `SubagentStop` | agent type |

### 4.3 制約

- Hookはタイムアウトを持つ。Schneeのフックは短時間（既定2秒ハード）で終了し、重い処理はキューへ。
- `UserPromptSubmit` のコンテキスト追加はトークン予算を守る。
- プラグインのインストール・信頼はユーザーの明示操作を要する。
- Claude Codeの内部セッション形式は非公開・変更されうる。**公式に文書化されたイベントのみ**に依存し、内部ファイルの直接読取を正本としない。

## 5. OpenCode アダプター

### 5.1 利用する公式機能（確認済み 2026-12-17、docs: opencode.ai）

- **Plugin**（`.opencode/plugins/`、`opencode.json(c)` の `plugins`）: JavaScript/TypeScriptモジュール。
- **Plugin hooks**（V1）: `event`, `chat.message`, `chat.params`, `chat.headers`, `permission.ask`, `command.execute.before`, `tool.execute.before`, `tool.execute.after`, `shell.env`, `experimental.chat.messages.transform`, `experimental.session.compacting` 等（バージョンにより差異）。
- **Events**: `session.created`, `session.idle`, `session.compacted`, `session.error`, `file.edited`, `permission.asked` 等。
- **Skills**: `.opencode/skills/<id>/SKILL.md`、互換パス `.claude/skills`, `.agents/skills`、`skills` 設定配列、HTTPカタログ。
- **MCP**: MCPサーバー接続。`schnee connect opencode-mcp` が `opencode.json` の `mcp.schnee`（`type: "local"`, `command: ["schnee", "mcp"]`, `enabled: true`）をプレビューし、`--write` で追記する。既存の `mcp.*`・`permission` 等の設定と既存の `schnee` エントリは上書きせず、`opencode.jsonc` はコメントを保持できないため自動変更しない。クライアント設定の変更はプレビューと明示的な同意を必須とする。
- **Permissions**: `skill` アクションによる許可・拒否。

### 5.2 マッピング

| Schneeイベント | OpenCode | 備考 |
| --- | --- | --- |
| `session.started` | `event(session.created)` | |
| `prompt.submitted` | `chat.message` | |
| `tool.completed` | `tool.execute.after` | |
| `tool.failed` | `tool.execute.after`（エラー時） | |
| `file.changed` | `event(file.edited)` | |
| `session.checkpoint` | `experimental.session.compacting` / `event(session.compacted)` | 圧縮前後 |
| `session.idle` | `event(session.idle)` | チェックポイント契機 |
| `session.ended` | `event(session.deleted)` / idle | 明示終了イベントの有無を確認 |
| `agent.response` | `event(session.idle)`（Stop相当） | 公式の応答完了イベントがあれば優先 |
| `permission.decision` | `permission.ask` | 学習の承認とは別物 |

### 5.3 制約

- OpenCode は V1/V2 のAPI差がある。アダプターはバージョン検出し、対応するフックのみ登録する。
- OpenCodeのセッション履歴は SQLite（既定 `~/.local/share/opencode/opencode.db`、`opencode debug paths db` で確認、`OPENCODE_DB` で変更可）に保存される（二次情報で一致、公式docsで実装時に再確認）。取込目的では `opencode.db` を直接読まず、`opencode export` 等の公式手段のみを使う。公式手段がない場合は「未対応」と報告し、非公開形式に依存しない。いかなる場合もDBを変更しない。
- PluginはOpenCodeプロセス内で動くため、重い処理を置かない。SQLite書込は短く、失敗は握りつぶさずログに残す。
- `tool.execute.before` で例外を投げるとブロックになるため、Schneeの学習処理はブロックを起こさない経路のみを使う（収集はafter/event）。

## 6. Codex アダプター

### 6.1 利用する公式機能（確認済み 2026-12-19）

- **Hooks**（`.codex/hooks.json` または `config.toml` の `[[hooks.*]]`）: Claude Code と同形のペイロード（`hook_event_name`, `session_id`, `tool_name`, `tool_input`）で `SessionStart`, `UserPromptSubmit`, `PostToolUse`, `PostToolUseFailure`, `Stop`, `SessionEnd`, `PreCompact`, `PostCompact` 等。プロジェクトフックは信頼済みプロジェクトで `/hooks` レビュー後に有効になる（Codex CLI 0.114.0 以降）。
- **Skills**: `.agents/skills/`（プロジェクト）、`~/.codex/skills/`（個人）。
- **MCP**: `.codex/config.toml` での MCP サーバー登録。`schnee connect codex-mcp` が `[mcp_servers.schnee]`（`command = "schnee"`, `args = ["mcp"]`）をプレビューし、`--write` で追記する。既存の `mcp_servers.*` と既存の `schnee` エントリは上書きせず、クライアント設定の変更はプレビューと明示的な同意を必須とする。
- **AGENTS.md**: 指示文の読み込み（学習データの正本としては使わない）。
- 認証情報（`~/.codex/auth.json` 等）は読取・保存・転送しない（CLNT-004, CLNT-CX-036）。

### 6.2 マッピング

| Schneeイベント | Codex | 備考 |
| --- | --- | --- |
| `session.started` | `SessionStart` | source |
| `prompt.submitted` | `UserPromptSubmit` | |
| `tool.completed` | `PostToolUse` | 成功 |
| `tool.failed` | `PostToolUseFailure` | 失敗 |
| `agent.response` | `Stop` | 応答完了 |
| `session.checkpoint` | `PreCompact` / `PostCompact` | 圧縮前後はジョブで表現 |
| `session.ended` | `SessionEnd` | reason |

### 6.3 制約

- フックのない旧バージョンでは `notify`（`agent-turn-complete`）のみで縮退し、警告を `schnee doctor` に集約する。
- セッション履歴の内部形式は非公開・変更されうる。公式の export 手段がないため取込は「未対応」と報告する。
- フックは短命に保ち、イベントとジョブの登録のみ行う（CLNT-002）。

## 7. Paperclip アダプター（任意・P2）

Paperclip はエージェント編成の制御プレーンであり、MCP サーバー/制御プレーンが設定されている場合のみ有効化する（CLNT-PC-040）。

### 7.1 利用する統合点

- **MCP リソース**: タスク文書（割当、説明、コメント、承認状態）を読み取り、セッションスナップショットのコアへマッピングする（CLNT-PC-041）。
- **MCP ツール**: 成果物の取得と、許可された制御プレーン操作（完了報告、ブロッカー更新、コメント）のみ（CLNT-PC-042, CLNT-PC-043）。
- **接続資格情報**: 環境変数または既存のクライアント機構に委ね、アダプターは読み取り・保存・ログ出力しない（CLNT-PC-044）。

### 7.2 制約

- 未設定・切断時は完全に無効化してローカル機能を継続し、`schnee doctor` に警告を集約する。
- 成果物の書込は設定された作業ディレクトリ内に限定する。
- SchneeLearning の承認・失効・ポリシー・権限は Paperclip 経由で変更できない（自己承認禁止）。
- フックストリームは存在しないためイベント収集は行わず、文脈は MCP 経由で取得する。
- MCP モックサーバーで接続・読取・書込拒否・切断・未設定を検証する（CLNT-PC-045）。

## 8. Skill連携

- 共通 `SkillAdapter` が `Active` のみを配布する。既定は管理型MCPロードで、互換モード（ネイティブSkillsディレクトリ）は明示設定時のみ。実行可能Skillは実行直前に再検証する。
- エクスポート先は設定で明示。未承認候補を置かない（SKILL-040）。
- クライアント標準のSkillsディレクトリを乗っ取らない。既存ファイルはバックアップとマニフェストで管理し、無断上書きしない。

## 9. モデル利用（ModelProvider）

| ID | 要件 |
| --- | --- |
| CLNT-020 | クライアントの認証情報を読み取らない。 |
| CLNT-021 | ホストのモデルを使う場合、公式に提供された手段（MCP sampling等）のみを使い、対応状況は `CapabilityDiscovery` で判定する。 |
| CLNT-022 | MCP sampling非対応の場合、外部OpenAI互換API等をユーザー設定で利用する。既定は無効。 |
| CLNT-023 | 送信前に機密区分を検査し、D2/D3を送信しない。 |
| CLNT-024 | モデルID・使用量・コストを記録し、予算上限を強制する。 |
| CLNT-025 | モデルが利用できなくても、学習のヒューリスティック段階と検索は継続する。 |

MCP sampling のClaude Code/OpenCodeにおける対応有無は**実装時に確認**する（未確認事項）。

## 10. 互換性マトリクス（初期）

| 機能 | Claude Code | OpenCode | Codex | 必須度 |
| --- | --- | --- | --- | --- |
| イベント収集（プロンプト/ツール/停止） | ○ hooks | ○ plugin hooks | ○ hooks | P0 |
| セッション開始・終了 | ○ | ○（一部イベント差異） | ○ | P0 |
| コンパクション検知 | ○ Pre/PostCompact | ○ compactingイベント | ○ Pre/PostCompact | P0 |
| 文脈注入 | ○ UserPromptSubmit | ○ chat.message / context hook | ○ UserPromptSubmit | P0 |
| Skillエクスポート | ○（.claude/skills） | ○（.opencode/skills） | ○（.agents/skills） | P0 |
| MCP検索 | ○ | ○ | ○ | P0 |
| サブエージェント | ○ | 要確認 | 要確認 | P1 |
| モデル提供 | MCP sampling 要確認 | sampling 要確認 | 要確認 | P1 |
| セッション履歴の直接取込 | 要確認 | 要確認 | 未対応 | P1 |

凡例: ○=文書化された機能で設計可能、要確認=公式仕様を実装時に確認。

## 11. 統合テスト

- 両クライアントのフックを模擬するテストハーネス（実クライアントなしでイベント列を再生）。
- 実クライアントを使うスモークテストは、バージョンを固定し、ネットワーク不要で実行する。
- イベント→候補→承認→検索→SkillエクスポートのE2Eシナリオを両クライアントで実行する。
- フックのタイムアウト・失敗・部分イベントを注入し、縮退を確認する。
- クライアント更新時の互換性チェックを `schnee doctor --clients` で実行できる。

## 12. 受入条件

| ID | 条件 |
| --- | --- |
| CLNT-AC-01 | 両クライアントで同一の LearningEvent に正規化される。 |
| CLNT-AC-02 | フックがタイムアウトしても学習ジョブが失われない。 |
| CLNT-AC-03 | クライアント未導入でも CLI と検索が動作する。 |
| CLNT-AC-04 | 認証情報を読むコードが存在しない（静的検査 + レビュー）。 |
| CLNT-AC-05 | 未知バージョンで警告し、基本機能が動作する。 |
| CLNT-AC-06 | 未承認Skillがクライアントの自動ロードパスに書き出されない。 |

## 13. 未決事項

- MCP sampling の両クライアントでの対応状況。
- OpenCode のセッション終了・履歴保存形式。
- Claude Code のセッション履歴取込の公式手段。
- 各クライアントのバージョン固定と追従ポリシー。
