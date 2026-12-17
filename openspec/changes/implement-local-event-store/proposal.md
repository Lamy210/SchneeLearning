## Why

イベント収集と学習処理を分離するには、永続的で検査可能なローカル保存が必要。SQLiteをローカル状態の正本とし、WAL・並列アクセス・再実行可能性を確立する。確定方針4に基づく。

## What Changes

- SQLiteスキーマ（events, jobs, episodes, candidates, sessions, usage, cache, schema_migrations）を定義する。
- 追記専用イベントログと一意制約を実装する。
- リース・冪等キー・再試行・dead letterを持つ永続ジョブキューを実装する。
- WAL、busy_timeout、短いトランザクション、並列ワーカーの規則を実装する。
- 保持期間・削除（prune）とバックアップAPIを実装する。
- `.schnee/local/` の隔離と `.gitignore` を必須にする。

## Capabilities

### New Capabilities

- `storage`: ローカルイベントログ、ジョブキュー、スキーマ移行、保持、バックアップ。

### Modified Capabilities

## Impact

- `src/memory/`（ローカルストア）と `src/shared/`（スキーマ）。
- 後続の学習・セッション・検索がすべて依存する。
- SQLiteドライバーのポート（ADR-0005）。
