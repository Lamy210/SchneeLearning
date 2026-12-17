## Why

OpenCodeをP0のファーストクラスクライアントとして接続する。公式のPlugin hooks、Events、Skills、MCPの範囲に依存し、セッションDBを直接変更しない。確定方針2・9に基づく。

## What Changes

- OpenCodeアダプターを実装する（V1/V2のフック差を吸収）。
- `chat.message`、`tool.execute.after`、`event`（session.*、file.edited、permission.*）、`experimental.session.compacting` を収集イベントへ対応付ける。
- Pluginとしてパッケージングし、既存設定を尊重する。
- ActiveなSkillのみを `.opencode/skills` へエクスポートする。
- MCPサーバーを登録する。
- 権限設定を無断変更せず、クライアントの権限判断を尊重する。
- バージョン検出と縮退、統合テストを実装する。

## Capabilities

### New Capabilities

### Modified Capabilities

- `client-adapters`: OpenCode固有のマッピング、Plugin構成、統合テストを追加する。

## Impact

- `src/connect/opencode/`
- ユーザーの `opencode.json(c)`、`.opencode/`、`opencode.db` を無断変更しない。
- OpenCodeのバージョン（V1/V2）でフックが異なるため、互換マトリクスを持つ。
