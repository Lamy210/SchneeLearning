## Why

Claude CodeをP0のファーストクラスクライアントとして接続する。公式のHooks、Plugins、Skills、MCPの範囲にのみ依存し、内部実装や認証情報には依存しない。確定方針2・9に基づく。

## What Changes

- クライアント共通契約を実装するClaude Codeアダプターを追加する。
- Hookイベント（SessionStart、UserPromptSubmit、PostToolUse、PostToolUseFailure、Stop、PreCompact、PostCompact、SessionEnd、SubagentStop）を収集イベントへ対応付ける。
- Plugin（`hooks/hooks.json`）としてのパッケージングを提供する。
- ActiveなSkillのみを `.claude/skills` へエクスポートする。
- MCPサーバー（検索・知識参照）を登録する。
- バージョン検出、能力検出、縮退を実装する。
- フィクスチャによる統合テストを実装する。

## Capabilities

### New Capabilities

### Modified Capabilities

- `client-adapters`: Claude Code固有のマッピング、プラグイン構成、統合テストを追加する。

## Impact

- `src/connect/claude-code/`
- ユーザーの `.claude/settings.json` や既存フックを無断変更しない。
- セッション履歴の直接取込は公式手段が確認できる場合のみ（P1）。
