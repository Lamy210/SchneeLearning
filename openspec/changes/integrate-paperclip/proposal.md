## Why

Paperclipはエージェント編成の制御プレーンであり、タスクの文脈・成果物の受け渡し・完了報告に使える。SchneeLearningがPaperclip管理の作業から学習し、引き継ぎを支援できると有用（P2）。ただし特定サービスへの必須依存は禁止（方針18）。

## What Changes

- PaperclipのMCP連携を任意の統合点として実装する。
- 割当・タスク文脈をセッションスナップショットへ取り込む。
- タスク文書・成果物をMCP経由で受け渡す。
- 完了・ブロッカーの更新は権限ある操作のみに限定する。
- サーバー未接続時は完全に無効化し、ローカル機能を継続する。
- 認証情報を読まない・記録しない。

## Capabilities

### New Capabilities

### Modified Capabilities

- `client-adapters`: Paperclip制御プレーンとの任意連携を追加する。

## Impact

- `src/connect/paperclip/`
- Paperclipがなくても全機能が動作する。
- 制御プレーン操作は既存の `paperclip` Skill/APIの規約に従う。
