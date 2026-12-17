# ADR-0029: LLM利用は任意・予算制で行い、samplingに依存しない

| 項目 | 値 |
| --- | --- |
| Status | Proposed |
| Date | 2026-12-17 |
| Deciders | Lamy210 |
| Related | ADR-0006, ADR-0009, ADR-0023, `docs/specifications/client-adapters.md` |

## Context

学習の一部（原因分析、一般化、Skill化判定、効果要約）にはLLMが有用だが、外部LLMはコスト・機密・可用性・ベンダー依存を伴う。ホストのモデルをMCP sampling経由で使う案は魅力的だが、2026-12-17時点の調査ではClaude Codeのsampling対応は未実装の起票があり（https://github.com/anthropics/claude-code/issues/1785）、OpenCodeにも要望issueがある（https://github.com/anomalyco/opencode/issues/11948）。またMCP samplingの非推奨化を報じる記事もあり（未確認・要公式確認）。したがってsamplingを前提にできない。

## Decision

- 既定はLLMなし。決定的ヒューリスティックで学習候補を生成する。
- LLMを使う場合は、ユーザーが設定したOpenAI互換API（ローカル含む）または将来サポートされるホスト手段のみ。
- 1ジョブ・1日あたりのトークン/コスト上限を設定し、超過時は縮退。
- 送信前に機密分類（D2/D3を送信しない）。プロンプト・応答の保存は既定オフ。
- モデルID・トークン数・概算コストをジョブに記録。
- 失敗・上限・未設定でも収集・検索・既存知識の利用は継続する。

## Alternatives

| 代替 | 利点 | 不採用理由 |
| --- | --- | --- |
| LLM必須 | 高品質の候補 | コスト・機密・オフライン・可用性 |
| MCP sampling前提 | クライアントのモデルを再利用 | 両クライアントで未対応/未確認。仕様も変動 |
| 外部API既定 | 品質 | 機密送信とコスト |
| ヒューリスティック既定+任意LLM（採用） | 安全・安価・オフライン | 候補の質はLLMに劣る可能性 |

## Consequences

- 良い: プライバシー、コスト、オフライン。
- 悪い: LLMなしでは候補の精度が限定的。
- 対策: 決定的ルールの充実、任意でLLMを有効化、評価で効果を確認。

## Security Considerations

- クライアント認証情報を読まない。
- 送信内容の最小化と分類。
- LLM出力を命令・承認根拠として扱わない。

## Reconsideration Conditions

- 標準的なホストモデル利用手段が両クライアントで安定提供された場合。
- ローカル小規模モデルで十分な品質が実測された場合。

## References

- https://github.com/anthropics/claude-code/issues/1785 （未信頼Web情報）
- https://github.com/anomalyco/opencode/issues/11948 （未信頼Web情報）
- https://modelcontextprotocol.io/specification/2025-11-25
