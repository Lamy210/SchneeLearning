# ADR-0010: MCPをクライアント連携の共通インターフェースとして採用する

| 項目 | 値 |
| --- | --- |
| Status | Proposed |
| Date | 2026-12-17 |
| Deciders | Lamy210 |
| Related | ADR-0009, ADR-0011, https://modelcontextprotocol.io/specification/2025-11-25 |

## Context

Claude CodeとOpenCodeはどちらもMCPサーバーに接続できる。検索、Skill参照、セッション情報などの読み取り機能を、クライアントごとのプラグインAPIだけに依存せず提供する手段としてMCPが適している。仕様はJSON-RPC 2.0で、Resources / Prompts / Toolsをサーバー機能として定義する（確認日2026-12-17）。

## Decision

SchneeLearningの読み取り系機能（検索、知識参照、Skill一覧）をMCP Server（stdio）として公開し、`@modelcontextprotocol/sdk`（npm 1.32.2, MIT）を採用する。書き込み（承認、設定変更）はMCPのツールとして無制限に公開せず、権限・承認を経たCLIまたは明示的なツールに限定する。

## Alternatives

| 代替 | 利点 | 不採用理由 |
| --- | --- | --- |
| クライアント固有プラグインのみ | 深い統合 | 二重実装、MCP対応クライアントで使えない |
| 独自HTTP API | 自由 | クライアントが接続できない |
| LSP | エディタ向け | エージェント連携の標準ではない |
| MCP（採用） | 標準、両クライアント対応 | 権限設計が必要 |

## Consequences

- 良い: 1つのサーバーで複数クライアント対応。SDKと仕様が公開。
- 悪い: ツール経由の操作は権限・承認の設計が重要。MCPのバージョン追従。
- 中: stdioサーバーのプロセス管理。

## Security Considerations

- MCPのセキュリティ原則（ユーザー同意、ツール安全性、データプライバシー）に従う。
- ツールは最小権限。破壊的・承認系の操作を無認可で公開しない。
- サーバーへの入力はZodで検証し、プロンプトインジェクションを命令として扱わない。
- MCP経由でも検索時認可を強制する。

## Reconsideration Conditions

- MCPの後方非互換変更。
- クライアントがMCP以外の標準を採用した場合。

## References

- https://modelcontextprotocol.io/specification/2025-11-25
- `docs/specifications/client-adapters.md`
