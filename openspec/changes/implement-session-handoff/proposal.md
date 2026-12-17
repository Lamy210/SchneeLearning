## Why

セッションをまたいだ引き継ぎと、過去セッションの再利用は、エージェントの実用性に直結する。ただしクライアント内部状態を完全復元するものではなく、共通の作業状態スナップショットで安全に引き継ぐ。確定方針11に基づく。

## What Changes

- 現在セッションの収集（開始・終了・アイドル・圧縮）を実装する。
- SessionSnapshot（タスク、決定、未完了、変更ファイル、利用Skill、エラー、テスト、レビュー、次手）を実装する。
- チェックポイント（Pre/PostCompact、SessionEnd、idle、手動）をジョブ経由で生成する。
- 過去セッションの取込（明示同意、機密除去、重複排除）を実装する。
- セッション検索（SchneeRecall再利用、権限フィルタ）を実装する。
- Claude Code↔OpenCode の引き継ぎ（ファイル/CLI経由）を実装する。
- 保持期間・削除・共有の制御を実装する。

## Capabilities

### New Capabilities

- `sessions`: セッション収集、スナップショット、チェックポイント、取込、検索、引き継ぎ、保持。

### Modified Capabilities

## Impact

- `src/session/`
- `integrate-claude-code` / `integrate-opencode` がイベントを供給する。
- 生ログはローカル限定、Gitには共有されたスナップショットのみ。
