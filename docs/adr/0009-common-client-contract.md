# ADR-0009: Claude CodeとOpenCodeの共通クライアント契約を定義する

| 項目 | 値 |
| --- | --- |
| Status | Proposed（確定方針: 両クライアントを同等のファーストクラスとして扱う） |
| Date | 2026-12-17 |
| Deciders | Lamy210 |
| Related | ADR-0003, ADR-0010, ADR-0024, `docs/specifications/client-adapters.md` |

## Context

Claude CodeはHooks（command/http/mcp_tool/prompt/agent）、Plugins、Skills、MCPを持つ（code.claude.com/docs、確認日2026-12-17）。OpenCodeはPlugin hooks（`event`, `chat.message`, `tool.execute.before/after`, `permission.ask` 等）とEvents、Skills、MCPを持つ（opencode.ai/docs、確認日同日）。両者のAPIは異なり、バージョンも変わる。どちらかに最適化すると、もう片方が二級になる。

## Decision

クライアント非依存の共通契約（`ClientAdapter`, `EventCollector`, `SessionAdapter`, `SkillAdapter`, `ContextProvider`, `FeedbackProvider`, `CapabilityDiscovery`, `ModelProvider`）を定義し、固有差異は `src/connect/<client>/` のアダプターに閉じ込める。CapabilityDiscoveryで機能差を吸収し、未対応は縮退する。P0から両方を対象とする。

## Alternatives

| 代替 | 利点 | 不採用理由 |
| --- | --- | --- |
| Claude Code優先 | 早期の実用性 | 方針2に反する。OpenCodeが二級化 |
| OpenCode優先 | 同 | 同 |
| MCPのみ共通 | 単純 | Hook/セッション/Skillの深い連携ができない |
| 共通契約+アダプター（採用） | 対称性、拡張性 | アダプターの保守コスト |

## Consequences

- 良い: 新クライアント（Codex, Paperclip）を追加しやすい。片方の変更が他方に漏れにくい。
- 悪い: 最小共通機能に合わせるため、クライアント固有の高度機能を使いにくい。
- 対策: `CapabilitySet` で任意機能を公開し、アダプターが実装可能な場合のみ使う。

## Security Considerations

- クライアントの認証情報を読まない（CLNT-004）。
- フックは短命にし、学習を実行しない。
- クライアントの出力・イベントは未信頼データとして検証する。

## Reconsideration Conditions

- クライアントが共通標準（例: 共通Agentイベント仕様）を採用した場合。
- アダプターの保守コストが共通契約の利点を上回った場合。

## References

- https://code.claude.com/docs/en/hooks
- https://opencode.ai/docs/plugins/
- https://opencode.ai/docs/skills/
