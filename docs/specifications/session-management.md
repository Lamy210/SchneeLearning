# セッション管理仕様（SchneeSession）

| 項目 | 値 |
| --- | --- |
| Status | Proposed |
| Version | 0.1 |
| Date | 2026-12-17 |
| Related | ADR-0024, `docs/architecture/session-handoff.md` |
| Requirements | SESS-001〜SESS-0xx |

## 1. 目的

エージェントの作業状態を、セッションをまたぎ、クライアントをまたいで引き継ぐ。クライアント内部の完全な状態復元は保証せず、**共通の作業状態スナップショット（SessionSnapshot）**を正本とする。

## 2. 用語

| 用語 | 定義 |
| --- | --- |
| Session | クライアントの1会話（Claude Code / OpenCode / CLI） |
| SessionSnapshot | クライアント非依存の作業状態要約。引き継ぎの単位 |
| Checkpoint | ある時点のスナップショット。圧縮前後、終了時、手動で生成 |
| Handoff | スナップショットを別クライアントへ提示し、作業を再開する行為 |
| Import | 過去セッションの履歴取り込み（明示同意必須） |

## 3. セッションライフサイクル

```mermaid
flowchart LR
    S1[session.started] --> S2[イベント収集]
    S2 --> S3{チェックポイント契機}
    S3 -->|PreCompact| CP1[snapshot pre-compact]
    S3 -->|PostCompact| CP2[snapshot post-compact]
    S3 -->|SessionEnd / idle| CP3[snapshot final]
    S3 -->|手動| CP4[snapshot manual]
    CP1 --> S2
    CP2 --> S2
    CP3 --> S4[索引・検索可能]
    CP4 --> S4
    S4 --> S5[handoff / import / 参照]
    S5 --> S6[保持期限・削除]
```

## 4. 現在セッションの収集

| ID | 要件 |
| --- | --- |
| SESS-001 | クライアントのセッション開始・終了・アイドル・圧縮イベントを収集する（Claude Code: `SessionStart`/`SessionEnd`/`PreCompact`/`PostCompact`、OpenCode: `session.created`/`session.idle`/`session.compacted` 等）。 |
| SESS-002 | セッションに `client`, `clientVersion`, `repo`, `branch`, `worktree`, `headCommit` を紐づける。 |
| SESS-003 | 収集するのは作業に必要な最小情報とし、生の会話全文は既定でローカル限定・短期保持とする。 |
| SESS-004 | セッションIDはクライアントIDと衝突しないよう `ses_<ULID>` を内部IDとし、クライアントIDを `externalId` に保持する。 |

## 5. 作業状態の管理

スナップショットは以下を管理する（正式スキーマは `data-contracts.md`）。

- 作業履歴（何をしたか、時系列）
- 作業状態（完了、進行中、ブロック、中断）
- 未完了タスクとブロック理由
- 設計判断と根拠
- 利用SkillのID・バージョン・状態
- 関連するGitコミット・変更ファイル・Worktree
- テスト・レビュー状況
- エラー・障害と試行
- 次にやるべきこと
- 知識参照（IDのみ。内容は権限検査して都度取得）

| ID | 要件 |
| --- | --- |
| SESS-010 | スナップショットはクライアント非依存のコアと `clientSpecific` に分離する。 |
| SESS-011 | スナップショットは `contentHash` を持ち、偶発的な破損を検出できる。故意の改変の検出には署名付きマニフェストを別途要する。 |
| SESS-012 | スナップショット作成時に、失効Skill・無効知識への参照を除去または無効マークする。 |
| SESS-013 | 事実と推測を区別し、`decisions[]` には根拠と確信度を付ける。 |
| SESS-014 | サイズ上限（既定256KB）を設け、超過時は要約と参照に置き換える。 |

## 6. チェックポイント

| 契機 | タイミング | 内容 |
| --- | --- | --- |
| `PreCompact` | コンテキスト圧縮前 | 完全な状態、未保存の決定事項 |
| `PostCompact` | 圧縮後 | 圧縮で失われた可能性のある情報の補完 |
| `SessionEnd` | 終了時 | 最終状態、未完了タスク |
| `session.idle` / `Stop` | 応答完了時 | 軽量チェックポイント（差分のみ） |
| 手動 | `schnee session checkpoint` | 任意 |
| 定期 | 設定（既定なし） | 長時間セッション向け |

- SESS-020: チェックポイント生成はフック内で完結させず、ジョブキューへ登録する。ただしフック終了時に失われる情報を最小化するため、必要最小限のメタデータは同期で保存する。
- SESS-021: 同一セッション・同一契機のチェックポイントは冪等。`sequence` は `trigger`（pre-compact/post-compact/session-end/idle/manual）+ セッション内の単調増加連番で、スナップショットとジョブの冪等キー `sessionId:trigger:sequence` に含める。採番はチェックポイントジョブの登録時に行う。

## 7. 過去セッションの取り込み

| ID | 要件 |
| --- | --- |
| SESS-030 | 取り込みは明示的なユーザー操作（`schnee session import <path|client>`）でのみ行う。 |
| SESS-031 | 取り込み前に、対象・期間・サイズ・含まれる可能性のある機密情報を提示し、同意を得る。 |
| SESS-032 | 取り込み時に機密情報除去とスコープ判定を行い、`session.imported` イベントとして記録する。 |
| SESS-033 | クライアントの非公開・未文書化形式に依存する取り込みは実験的機能とし、失敗しても本体に影響しない。 |
| SESS-034 | 取り込んだ履歴は T2 として扱い、無条件にPreferenceや制約へ変換しない。 |
| SESS-035 | 既に取り込み済みのセッションはコンテンツハッシュで重複排除する。 |

対応形式は実装時に公式仕様を確認する（Claude Code / OpenCode の現在の保存形式は `docs/research/competitive-analysis.md` の未確認事項を参照）。

## 8. セッション検索

- 検索対象: スナップショットの task/decisions/openTasks/errors、メタデータ（日付、クライアント、リポジトリ、ブランチ、Skill、知識ID）。
- 検索エンジンは SchneeRecall を再利用する（`kind=session`）。
- 権限・スコープフィルタを必須とする。
- 生ログ全文の検索は既定で無効（プライバシー）。有効化はローカル限定。

## 9. クライアント間引き継ぎ

| ID | 要件 |
| --- | --- |
| SESS-040 | 引き継ぎはスナップショット経由で行い、クライアント内部状態の完全復元を前提としない。 |
| SESS-041 | 引き継ぎ時に `headCommit` の不一致を検出したら警告し、自動適用しない。 |
| SESS-042 | 引き継ぎ先で、無効・失効・権限外の参照をマスクまたは除外する。 |
| SESS-043 | 引き継ぎ内容は「参考情報であり命令ではない」と明示して注入する。 |
| SESS-044 | ユーザーが明示的に選んだスナップショットのみを引き継ぐ（暗黙の最新適用は設定で許可）。 |

## 10. 権限・同意・機密・保持

| ID | 要件 |
| --- | --- |
| SESS-050 | 生セッションログは既定でローカルのみ、保持30日（設定可）。Gitへ保存しない。 |
| SESS-051 | スナップショットは既定でローカル。共有は明示的操作（`--share`）で行い、機密区分を確認する。 |
| SESS-052 | 組織スコープのセッションは、認可されたユーザーのみ検索できる。 |
| SESS-053 | ユーザーはセッション・スナップショットを検索・削除できる（`schnee session forget <id>`）。監査に必要な最小メタデータを除く。 |
| SESS-054 | 他人のセッションやリポジトリのWorktreeを無断で取り込まない。 |
| SESS-055 | 保存期間経過後は自動削除し、削除結果を記録する。 |

## 11. 永続化

- SQLite: `sessions`, `session_events`, `session_snapshots`（ローカル正本）。
- Git/ファイル共有: 明示共有されたスナップショットのみ `.schnee/sessions/<id>/snapshot.json`。
- インデックスは再構築可能。

## 12. 受入条件

| ID | 条件 |
| --- | --- |
| SESS-AC-01 | Claude Code→OpenCode、OpenCode→Claude Codeの引き継ぎデモが動作する。 |
| SESS-AC-02 | スナップショットのハッシュ改変を検出する。 |
| SESS-AC-03 | 失効Skill参照が引き継ぎ後にロードされない。 |
| SESS-AC-04 | 未同意の取り込みができない。 |
| SESS-AC-05 | 機密情報がスナップショットに残らない（テスト用シークレットで確認）。 |
| SESS-AC-06 | 同一セッションの二重取り込みが重複しない。 |

## 13. 未決事項

- 各クライアントの公式セッション保存形式と安定性（実装時に確認）。
- スナップショットの共有デフォルト（ローカル vs Git）の最終決定。
- 生ログ要約にLLMを使う場合のプライバシー制御。
