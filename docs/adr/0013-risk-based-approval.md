# ADR-0013: リスクベースで承認をルーティングする

| 項目 | 値 |
| --- | --- |
| Status | Proposed（確定方針: リスクに応じ自動承認・独立レビュー・人間承認を使い分ける） |
| Date | 2026-12-17 |
| Deciders | Lamy210 |
| Related | ADR-0012, ADR-0030, `docs/specifications/security-model.md` |

## Context

すべての学習候補を人間が承認するとスケールしない。すべて自動承認すると危険。影響度は候補の種類・スコープ・実行可能性で大きく異なる。

## Decision

3段階のリスク:

- **R0（自動承認）**: 読み取り専用、狭いスコープ、根拠が決定的（例: 検証済みテストからのFact）、実行権限なし。ポリシーで許可された場合のみ、監査記録付き。
- **R1（独立レビュー）**: Lesson、Decision、Preference、Negative Knowledge、回帰テスト候補。生成者と別のエージェントまたは人間がレビュー。
- **R2（人間承認）**: 実行可能Skill、Constraint、組織スコープ、外部Skill、品質ルールの設定変更、高影響。

既定は安全側（不明ならR2）。承認は内容ハッシュに束縛。承認と実行権限は分離。

## Alternatives

| 代替 | 利点 | 不採用理由 |
| --- | --- | --- |
| 全自動 | 高速 | 危険、誤学習 |
| 全人間 | 安全 | スケールしない |
| 固定ルールのみ | 単純 | 文脈の影響を無視 |
| 3段階リスク（採用） | バランス | リスク評価の精度が必要 |

## Consequences

- 良い: 低リスクは自動化、高リスクは人間。
- 悪い: リスク評価の誤りが危険。
- 対策: 既定R2、理由必須、評価指標でキャリブレーション、独立レビュー。

## Security Considerations

- 生成者と承認者の分離（SEC-INV-011）。
- 承認者は自己の生成物を承認できない。
- 緊急時でも失効の解除は不可。
- 承認・失効の監査チェーン。

## Reconsideration Conditions

- リスク評価の誤分類率が高い場合（LearningBench）。
- 人間承認の負荷が持続不能な場合（自動化範囲の見直し）。

## References

- `docs/specifications/skill-lifecycle.md` 第5節
- `docs/specifications/security-model.md` 第5節
