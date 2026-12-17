## Why

承認済み知識・Skill・ポリシー・承認記録をチームで共有し、監査可能にするにはGitを正本にする必要がある。SQLiteだけではPRレビュー・履歴・復元ができない。確定方針4とデータ契約に基づく。

## What Changes

- `.schnee/knowledge/`, `.schnee/skills/`, `.schnee/policies/`, `.schnee/governance/` をGit正本として実装する。
- 承認・失効記録の追記専用ハッシュチェーンを実装する。
- 起動時/`schnee sync` の照合とインデックス差分更新を実装する。
- パス限定コミットと他エージェント変更の保護を実装する。
- GitとSQLiteの不整合・部分失敗・重複・競合の扱いを実装する。
- レコードのバックアップ、復元、マイグレーションを実装する。

## Capabilities

### New Capabilities

- `governance`: 承認・失効・監査・スコープ・権限の記録と検証。

### Modified Capabilities

- `storage`: Git正本とSQLiteの照合・同期を追加する。

## Impact

- `src/memory/`（Gitストア）、`src/governance/`（承認・失効）。
- Git操作はパス限定。他エージェントのstaged変更を巻き込まない。
- 承認状態はSQLiteから再構築できる。
