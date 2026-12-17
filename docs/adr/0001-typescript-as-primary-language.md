# ADR-0001: TypeScriptを主要開発言語として採用する

| 項目 | 値 |
| --- | --- |
| Status | **Accepted**（確定方針3） |
| Date | 2026-12-17 |
| Deciders | Lamy210 |
| Related | ADR-0002, ADR-0025, `openspec/changes/establish-project-foundation` |

## Context

SchneeLearningはCLI、MCPサーバー、Claude Code / OpenCodeのPlugin、SDKを提供する。両クライアントのプラグインAPIはJavaScript/TypeScriptで、MCPの公式SDKもTypeScript (`@modelcontextprotocol/sdk`) を持つ。データ契約（イベント、知識、Skill、承認）は複雑な判別共用体を多用するため、型安全性と単一のスキーマ定義からランタイム検証を生成できることが重要である。Pythonの競合（Mem0、Graphiti、AutoSkill）は豊富だが、クライアント統合とnpm配布の観点でTypeScriptが優位である。

## Decision

TypeScript（strict）を主要開発言語とする。Node.js 24 LTS向けにビルドし、npmで配布する。型定義はZodスキーマから導出し、ランタイム検証と静的型の二重管理を避ける。Pythonは初期の必須依存にしない。

## Alternatives

| 代替 | 利点 | 不採用理由 |
| --- | --- | --- |
| Python | ML/NLPエコシステム、競合実装が豊富 | クライアントPlugin、MCP、npm配布との統合が複雑。二言語構成は初期の保守負担増 |
| Go | 単一バイナリ、高速、並行性 | Plugin/SDKエコシステム、型付きスキーマの共有で劣る |
| Rust | 性能・安全性 | 開発速度、参加者ハードル、エコシステム |
| JavaScript | 学習コスト低 | 型安全性・契約の表現力が不足 |

## Consequences

- 良い: クライアントSDK・MCP SDK・npm配布と一体。型とスキーマの共有。OSS参加者が多い。
- 悪い: Embedding推論・NLPの選択肢はPythonに劣る。Transformers.js等で補い、必要ならオプションのサイドカーとする。
- 中: `node:sqlite` や `Intl.Segmenter` などNode標準機能に依存する。

## Security Considerations

- 型で境界を表現できるが、実行時検証（Zod）を省略しない。外部入力はすべて `unknown` から検証する。
- 依存パッケージのサプライチェーン（lockfile、監査、ピン留め）を必須とする。

## Reconsideration Conditions

- Embedding/ML処理でTypeScriptの性能・品質が実測で不足し、別言語のサイドカーが必要になった場合。
- 主要クライアントがTypeScript以外のプラグインを必須にした場合。

## References

- 確定方針3（本リポジトリの仕様策定指示）
- `docs/research/technology-selection.md`
- https://modelcontextprotocol.io/specification/2025-11-25
