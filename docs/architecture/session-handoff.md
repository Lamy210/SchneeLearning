# セッション引き継ぎシーケンス

| 項目 | 値 |
| --- | --- |
| Status | Proposed |
| Date | 2026-12-17 |
| Related | ADR-0024, `docs/specifications/session-management.md` |

クライアント内部の完全な状態復元は保証しない。**共通の作業状態スナップショット（SessionSnapshot）**を介して引き継ぐ。

## 1. チェックポイント生成（Claude Code → スナップショット）

```mermaid
sequenceDiagram
    autonumber
    participant U as ユーザー
    participant CC as Claude Code
    participant H as Schnee Hook (Claude Code)
    participant Q as SQLite ジョブキュー
    participant W as schnee worker
    participant G as Git / .schnee

    U->>CC: 作業（プロンプト/ツール/編集）
    CC->>H: PreCompact / SessionEnd / Stop イベント
    H->>H: 機密情報除去 + 最小メタデータ抽出
    H->>Q: enqueue(session.checkpoint, source=claude-code)
    H-->>CC: 即時応答（ブロックしない）
    W->>Q: lease job
    W->>G: 直近コミット・変更ファイル・未完了タスクを読む
    W->>W: SessionSnapshot 生成（決定事項/次手/利用Skill版/エラー）
    W->>G: SQLite session_snapshots（既定ローカル）/ .schnee/sessions/<id>/snapshot.json（--share 時のみ）
    W->>Q: complete（冪等キー: sessionId:trigger:sequence）
```

## 2. 引き継ぎ（Claude Code → OpenCode）

```mermaid
sequenceDiagram
    autonumber
    participant U as ユーザー
    participant CC as Claude Code
    participant SL as schnee CLI
    participant FS as スナップショット
    participant OC as OpenCode
    participant P as Schnee Plugin (OpenCode)

    U->>CC: /handoff（または schnee session handoff --to opencode）
    CC->>SL: セッション終了イベント（SessionEnd）
    SL->>FS: snapshot（redacted, schema v1, contentHash）
    U->>OC: 新規セッション開始
    OC->>P: session.created / chat.message
    P->>FS: 最新スナップショットを検索（スコープ・権限検査）
    P->>P: 検証（ハッシュ・失効・機密区分）
    P-->>OC: コンテキスト注入（要約 + 参照 + 注意書き）
    OC->>U: 未完了タスク・決定事項を提示
    U->>OC: 「続きをやって」
    OC->>P: tool.execute.after（必要に応じ利用記録）
```

## 3. 逆方向（OpenCode → Claude Code）

同じスナップショット形式を使う。クライアント固有のフィールドは `clientSpecific` 名前空間に隔離し、共通コアは変更しない。

```mermaid
sequenceDiagram
    autonumber
    participant U as ユーザー
    participant OC as OpenCode
    participant P as Schnee Plugin (OpenCode)
    participant Q as ジョブキュー
    participant W as worker
    participant FS as スナップショット
    participant CC as Claude Code
    participant H as Schnee Hook (Claude Code)

    U->>OC: 作業中断 / session.idle
    OC->>P: event(session.idle) / experimental.session.compacting
    P->>Q: enqueue(checkpoint)
    W->>FS: snapshot 生成
    U->>CC: claude 起動（同一リポジトリ）
    CC->>H: SessionStart
    H->>FS: 最新スナップショット検索
    H-->>CC: additionalContext（予算内）
```

## 4. スナップショットの内容（要約）

| フィールド | 必須 | 説明 |
| --- | --- | --- |
| `id`, `schemaVersion`, `createdAt`, `contentHash` | ○ | 識別と完全性 |
| `client` | ○ | `claude-code` / `opencode` / `cli` とバージョン |
| `repo`, `branch`, `worktree`, `headCommit` | ○ | 作業位置（パスは正規化） |
| `task` | ○ | 目的・現状・完了条件 |
| `decisions[]` | ○ | 決定事項と根拠（Fact/推測の区別） |
| `openTasks[]` | ○ | 未完了・ブロック理由 |
| `changedFiles[]` | ○ | 変更ファイルと状態（staged/unstaged） |
| `skillsUsed[]` | ○ | Skill ID + バージョン + 状態 |
| `errors[]` | ○ | 直近エラーと試行 |
| `tests`, `review` | ○ | テスト・レビュー状況 |
| `knowledgeRefs[]` | ○ | 関連知識ID |
| `nextSteps[]` | ○ | 次にやるべきこと |
| `redaction` | ○ | 除去済み区分、未確認事項 |
| `clientSpecific` | - | クライアント固有（他クライアントは無視） |

正式スキーマは `docs/specifications/data-contracts.md`。

## 5. 失敗時の扱い

| 失敗 | 挙動 |
| --- | --- |
| スナップショットが古い | 警告し、`headCommit` 不一致を明示。自動適用しない。 |
| ハッシュ不一致 | 破棄し、再生成を促す。 |
| 失効したSkillを参照 | 参照を無効として表示し、ロードしない。 |
| 機密区分が権限外 | フィールド単位でマスクし、マスクした事実を記録する。 |
| スナップショット不存在 | 空の引き継ぎとして続行。 |
