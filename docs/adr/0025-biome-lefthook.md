# ADR-0025: BiomeとLefthookを初期開発基盤から採用する

| 項目 | 値 |
| --- | --- |
| Status | **Accepted**（確定方針13） |
| Date | 2026-12-17 |
| Deciders | Lamy210 |
| Related | ADR-0026, `docs/specifications/quality-gates.md` |

## Context

初期から一貫したフォーマット・Lint・フックが必要。ESLint+Prettierは設定が複雑で遅い。HuskyはNode依存。BiomeはRust製で高速・Lint+Format一体。Lefthookは言語非依存で並列実行できる。GitHub Actionsが使えない環境でも品質を保つ必要がある（方針14）。

## Decision

Biome（2.6.11、MIT OR Apache-2.0）をformatter+linter、Lefthook（2.3.3、MIT）をGitフックとして初期から採用する。unsafeな自動修正は既定で禁止。既存フックを上書きしない。フックは唯一の品質境界ではなく、ローカル検証証跡とレビューを併用する。

## Alternatives

| 代替 | 利点 | 不採用理由 |
| --- | --- | --- |
| ESLint + Prettier | 圧倒的なエコシステム | 遅い、設定が二重、依存が多い |
| oxlint + Prettier | 高速 | 統合の成熟度、方針との整合 |
| dprint | 高速フォーマット | Lintなし |
| Husky + lint-staged | 一般的 | Node依存、遅い |
| simple-git-hooks | 軽量 | 並列・言語非依存の柔軟性で劣る |
| Biome + Lefthook（採用） | 高速、単一設定、言語非依存 | エコシステムはESLintに劣る |

## Consequences

- 良い: 高速、設定が1つ、フックが高速。
- 悪い: Biome固有ルールの不足、Lefthookの学習コスト。
- 対策: 不足ルールは型検査・テスト・dependency-cruiserで補う。

## Security Considerations

- フックをセキュリティ境界にしない（アプリ側で検証）。
- 機密検査は別ツール（secretlint等）で行う。
- `--no-verify` を禁止しないが、PRに代替証跡を要求する。

## Reconsideration Conditions

- Biomeに必要なルールがない、またはLefthookがプラットフォームで動かない場合。
- エコシステムが別の標準に移行した場合。

## References

- `docs/specifications/quality-gates.md`
- npmメタデータ（確認日2026-12-17）: biome 2.6.11, lefthook 2.3.3
