# ADR-0024: セッション引き継ぎは共通スナップショットで行う

| 項目 | 値 |
| --- | --- |
| Status | Proposed |
| Date | 2026-12-17 |
| Deciders | Lamy210 |
| Related | ADR-0009, `docs/specifications/session-management.md`, `docs/architecture/session-handoff.md` |

## Context

Claude CodeとOpenCodeは内部セッション形式が異なり、変更もされる（OpenCodeはSQLiteの `opencode.db` に保存、Claude Codeの内部形式は非公開・未確認）。内部形式を直接変換・復元する設計は壊れやすく、移植性がない。一方、開発者は「続きをやって」と思っている。

## Decision

クライアント非依存の `SessionSnapshot` を共通形式として定義し、チェックポイント（PreCompact/PostCompact/SessionEnd/idle/手動）と明示的な引き継ぎで受け渡す。内部状態の完全復元は保証しない。スナップショットはコア + `clientSpecific` に分離し、ハッシュで偶発的な破損を検出し（故意の改変は署名付きマニフェストで別途保護し）、失効・権限・機密区分を適用する。生ログは既定ローカル・短期保持。

## Alternatives

| 代替 | 利点 | 不採用理由 |
| --- | --- | --- |
| クライアント内部形式の直接変換 | 完全復元に近い | 非公開・変更に弱い、両方向の保守が重い |
| 生の会話全文を渡す | 情報が漏れない | トークン過多、機密、無関係情報 |
| 手動の要約メモ | 単純 | 忘れる、形式が揃わない |
| 共通スナップショット（採用） | クライアント中立、検証可能、引き継ぎに十分 | 完全復元はできない |

## Consequences

- 良い: 両クライアントで同じ仕組み。新クライアントもコアを再利用。
- 悪い: エディタのカーソル位置など完全な内部状態は失われる。
- 対策: 未完了タスク・決定事項・次手を重点的に記録する。

## Security Considerations

- 機密除去と権限検査を生成時・注入時に行う。
- スナップショットは「命令ではなく参考情報」として注入する。
- 失効Skillへの参照を無効化する。
- 生ログをGitに置かない。

## Reconsideration Conditions

- クライアントが共通のセッション形式を公開した場合。
- 完全復元が必要なユースケースが実証された場合（クライアント固有のエクスポートを併用）。

## References

- `docs/architecture/session-handoff.md`
- `docs/specifications/session-management.md`
