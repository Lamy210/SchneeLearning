## 1. スキーマとドライバー

- [x] 1.1 `SqliteDriver` ポートと `node:sqlite` アダプターを定義し、`bun:sqlite` / `better-sqlite3` の適合テスト計画を用意する。（PR #110）
- [x] 1.2 マイグレーション `0001_initial` を作成: `events`, `jobs`, `episodes`, `candidates`, `sessions`, `session_snapshots`, `usage`, `cache`, `schema_migrations`, `metadata`。（events/jobs は 0001_initial、学習・セッション基盤テーブルは 0006_learning_sessions で追加（前方マイグレーションのみ、DATA-012）。episodes/candidates はイベントからも導出可能だが、session-handoff と学習パイプラインのローカル正本としてテーブルを持つ。`docs/specifications/session-management.md` §11 が規定する `session_events` は `events` テーブル（`session_id` + `events_session_time` インデックス）で実現している。tests/unit/event-store-schema.test.ts）
- [x] 1.3 インデックス追加: `events(event_key UNIQUE)`, `events(session_id, occurred_at)`, `jobs(state, available_at, priority)`, `jobs(idempotency_key UNIQUE)`, `candidates(episode_id)`, `candidates(content_hash)`。（0001 の UNIQUE 制約・events_session_time・jobs_ready に加え、0006 で candidates_episode・candidates_content_hash・sessions_scope・session_snapshots_session・usage_scope_time を追加）
- [x] 1.4 PRAGMA設定: `journal_mode=WAL`, `busy_timeout=5000`, `synchronous=NORMAL`, `foreign_keys=ON`、ファイル権限0600。

## 2. イベントストア

- [x] 2.1 `appendEvent` を実装（除去レポート、サイズ上限）。（PR #110）
- [x] 2.2 重複配送テストを追加する。
- [x] 2.3 WALクラッシュリカバリのテストを追加する。（tests/integration/wal-recovery.test.ts: 未コミットの WAL フレームをクラッシュ相当のコピーから復旧し、コミット済みデータのみ残る）
- [x] 2.4 イベントとジョブの同一トランザクション登録（Outbox）を実装する。

## 3. ジョブキュー

- [x] 3.1 `enqueue`, `lease`, `heartbeat`, `complete`, `fail`, `cancel`, `recoverExpired` を実装する。（`src/memory/local/jobs.ts`、`cancelJob` は取消後の完了/失敗を拒否）
- [x] 3.2 指数バックオフとdead letterを実装する。
- [x] 3.3 二ワーカー競合とクラッシュのテストを追加する。
- [x] 3.4 グレースフルシャットダウン付きの `schnee worker` ループを実装する。（`--watch` と SIGINT/SIGTERM → AbortSignal で実行中ジョブ完了後に停止、tests/integration/worker-shutdown.test.ts）
- [x] 3.5 リースのフェンシングトークンを実装し、旧ワーカーの完了を拒否するテストを追加する。

## 4. 保持とバックアップ

- [x] 4.1 保護レコード検査付きの `prune` を実装する。（`purgeRetention` は有効ジョブのアンカーイベントを保護、`schnee prune --before <date> [--dry-run]`、tests/integration/prune-cli.test.ts）
- [x] 4.2 `backup`（オンラインバックアップAPI）+ `backup verify` + `restore` を実装する。（`src/memory/local/backup.ts` の `VACUUM INTO` スナップショット + integrity_check、`schnee backup` / `backup verify <file>` / `restore <file> --yes`、tests/integration/backup-restore.test.ts）
- [x] 4.3 `doctor` に整合性、スキーマ版、WALサイズ、ディスク空きの確認を追加する。（integrity_check・schema版に加え WAL サイズと空き容量を報告）

## 5. 検証

- [x] 5.1 10セッション並列のテスト。（tests/integration/parallel-sessions.test.ts: 10 プロセスが同時に書き込み、コミット済み書込の消失 0・整合性 ok。同時オープン時の `busy_timeout` 設定順序のバグも修正）
- [x] 5.2 `openspec validate implement-local-event-store --strict`。
- [x] 5.3 性能仕様向けに、挿入・検索周辺のベースライン遅延を測定する。（PR #110）
