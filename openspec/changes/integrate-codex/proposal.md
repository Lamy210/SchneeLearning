## Why

Claude CodeとOpenCodeに続き、Codexを追加のクライアントとして接続する（P2）。共通契約があるため、アダプターのみを追加すればよい。Codexの公式機能（AGENTS.md、Skills、Plugin）の範囲に依存する。

## What Changes

- Codexアダプターを実装する（共通契約の実装）。
- AGENTS.md / Skills / Plugin等の公式機能を通じたイベント収集を実装する。
- ActiveなSkillのみをCodexのSkillsディレクトリへエクスポートする。
- MCPサーバーを登録する。
- バージョン・能力検出と縮退を実装する。
- 認証情報を読まない。

## Capabilities

### New Capabilities

### Modified Capabilities

- `client-adapters`: Codex固有のマッピング、Skillsエクスポート、統合テストを追加する。

## Impact

- `src/connect/codex/`
- Codexの公式仕様は実装時に確認する（本仕様では未確認事項を明示）。
- 既存の設定・Skillsを無断変更しない。
