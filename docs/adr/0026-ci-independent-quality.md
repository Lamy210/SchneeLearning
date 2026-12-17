# ADR-0026: CIに依存せずローカル検証で品質を担保する

| 項目 | 値 |
| --- | --- |
| Status | **Accepted**（確定方針14） |
| Date | 2026-12-17 |
| Deciders | Lamy210 |
| Related | ADR-0025, `docs/specifications/quality-gates.md` |

## Context

GitHub Actionsが無効・停止・制限される環境がある（エアギャップ、組織ポリシー、予算、障害）。CIが唯一の品質境界だと、その環境では品質保証ができない。一方、ローカル検証は「実行した」ことの証明が弱く、環境依存でもある。

## Decision

ローカルで完結する検証コマンド `bun run check` と、コミットSHAに紐づく `VerificationAttestation`（ツール版、コマンド、終了コード、所要時間、環境、出力ダイジェスト）を生成する `schnee verify --attest` を提供する。CIがある場合は結果と照合する。フック、ローカル検証、PRレビューの三段で品質を担保し、フックを唯一の境界にしない。

## Alternatives

| 代替 | 利点 | 不採用理由 |
| --- | --- | --- |
| CI必須 | 標準的、再現性 | 方針14に反する |
| フックのみ | 自動 | 迂回可能、唯一の境界になる |
| ローカル検証+証跡+レビュー（採用） | CIなしでも品質、監査可能 | 証跡は正しさの証明ではない |
| 署名付き証跡（Sigstore等） | 強い真正性 | 初期は過剰、将来検討 |

## Consequences

- 良い: どこでも品質を担保。PRに検証を添付。
- 悪い: 環境差、なりすましの余地（ローカル）。
- 対策: 環境情報を証跡に含め、CI結果と照合。レビューで確認。

## Security Considerations

- 証跡を「正しさの証明」と見なさない。
- 検証コマンド自体の改ざんをレビューで防ぐ。
- 将来は署名付き証跡を検討。

## Reconsideration Conditions

- CIが常に利用可能になった場合でも、ローカル手段は維持する（方針）。
- 証跡の真正性が要件になった場合（署名）。

## References

- `docs/specifications/quality-gates.md` 第5節
