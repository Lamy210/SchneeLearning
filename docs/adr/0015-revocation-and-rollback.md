# ADR-0015: 知識の失効・取消・ロールバックは状態遷移で行う

| 項目 | 値 |
| --- | --- |
| Status | Proposed |
| Date | 2026-12-17 |
| Deciders | Lamy210 |
| Related | ADR-0014, ADR-0013, `docs/specifications/skill-lifecycle.md` |

## Context

誤った知識・危険なSkillは即時に使えなくする必要がある。削除すると監査・再現・原因分析ができない。失効と承認の競合、キャッシュ・エクスポート済みコピーの再利用も問題になる。

## Decision

削除ではなく状態変更で無効化する。`active → revoked | superseded | deprecated | expired`。Skillは `Revoked` を終端とし、再有効化は新ID。失効は承認より優先し、検索・ロード時に再確認する。ロールバックは過去の承認済み内容から新バージョンを作成する（旧レコードの直接再活性化は禁止）。失効理由コードを必須とする。

## Alternatives

| 代替 | 利点 | 不採用理由 |
| --- | --- | --- |
| 物理削除 | 即時・単純 | 監査不能、参照切れ、再発分析不能 |
| フラグのみ（履歴なし） | 軽量 | 誰がいつなぜ失効したか不明 |
| 旧版の直接再活性化 | 簡単 | 承認の履歴が曖昧、危険な版を復活させうる |
| 状態遷移+新バージョン（採用） | 監査可能、安全 | データ増 |

## Consequences

- 良い: 監査可能、可逆、安全。
- 悪い: 参照側は常に状態を確認する必要。
- 対策: 読み込み時チェックを強制、インデックスに状態列。

## Security Considerations

- 失効はキャッシュ・インデックス・スナップショット・エクスポートより優先（SEC-INV-010）。
- 失効の解除は人間＋セキュリティ管理者でも「新承認」を要求。
- 承認記録との競合は失効を優先。

## Reconsideration Conditions

- クライアントがロード時再確認を提供しない場合の代替（TTL、マニフェスト）。
- 法的削除要求への対応（完全削除の限界を明記）。

## References

- `docs/specifications/skill-lifecycle.md` 第5節
- `docs/architecture/recovery.md`
