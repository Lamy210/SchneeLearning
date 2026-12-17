# ADR-0030: 自己改善の安全境界を定める

| 項目 | 値 |
| --- | --- |
| Status | Proposed |
| Date | 2026-12-17 |
| Deciders | Lamy210 |
| Related | ADR-0013, ADR-0015, `docs/specifications/security-model.md`, `docs/specifications/learning-engine.md` |

## Context

SchneeLearningは自身の経験から知識・Skillを更新する。将来は自身の開発にも学習機能を適用する（方針17）。学習ループが自分自身の制御（承認ポリシー、品質ゲート、フック、コード、権限）を変更できると、安全境界が意味を失う（T-18、T-20）。

## Decision

学習プロセスが書き込める対象を**ホワイトリスト**で制限する:

- 許可: 学習候補、Episode、知識レコード（承認後）、Skill本体（承認後）、評価記録、利用履歴。
- 禁止: `.schnee/policies/`、承認・失効記録（承認サービス経由のみ）、`schnee.config.json`、`.mcp.json`、クライアント設定（`.claude/settings.json`、`opencode.json(c)`）、`biome.json`、`.lefthook.yml`、`tsconfig.json`、`vitest.config.*`、CIワークフロー、`package.json` の scripts、`.lefthook/`、フック設定、`.git/hooks/*`、SchneeLearning自身のソースコード、依存、インストール済みSkillの実行権限。

追加の境界:

- 生成者と承認者を分離する（同一エージェント不可）。
- `Revoked` は終端で、学習から解除できない。
- 失効は常に承認・キャッシュに優先する。
- 学習からのネットワークアクセスは既定で不可。
- 変更は監査ログに残し、人間が差分を確認できる。
- レート制限（1期間あたりの候補数・Skill数）を設ける。
- 学習を停止するキルスイッチ（設定/CLI）を提供する。
- 制御プレーンの設定変更は人間承認の別操作とする。

## Alternatives

| 代替 | 利点 | 不採用理由 |
| --- | --- | --- |
| 完全自律（制限なし） | 最速の自己改善 | 制御不能リスク。T-18/T-20に反する |
| 完全手動 | 安全 | 学習の意味がない |
| ホワイトリスト+承認分離（採用） | 自動化と安全の両立 | 実装と監査のコスト |
| OSサンドボックスのみ | 強力 | 権限の意味論や承認の整合性は別途必要 |

## Consequences

- 良い: 学習の暴走・品質ゲート無効化を防ぐ。
- 悪い: 学習の適用速度は遅い。
- 対策: R0/R1の自動化で速度を補い、制御プレーンは人間に限定。

## Security Considerations

- 静的検査（依存方向、書込可能パス）と動的テスト（書き込み拒否）の両方で検証。
- 承認チェーンと失効のハッシュ検証。
- キルスイッチは学習プロセスから無効化できない場所に置く。

## Reconsideration Conditions

- 十分な評価と監査の下で、限定的な制御プレーン変更の自動化が検証された場合（人間承認の原則は維持）。
- 規制や組織ポリシーの要件変化。

## References

- `docs/specifications/security-model.md` T-18, T-20
- `docs/evaluation/security-evaluation.md` SECE-T18, SECE-T20
