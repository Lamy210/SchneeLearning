# ADR-0014: 知識を不変レコード+バージョンで管理する

| 項目 | 値 |
| --- | --- |
| Status | Proposed |
| Date | 2026-12-17 |
| Deciders | Lamy210 |
| Related | ADR-0004, ADR-0015, `docs/specifications/data-contracts.md` |

## Context

知識は訂正・統合・一般化される。既存レコードを直接編集すると、承認の根拠・監査・再現性が失われる。Gitは不変オブジェクトの履歴に適する。

## Decision

知識レコードは1ファイル1レコード、`version` を単調増加、`contentHash` を内容の同一性とする。更新は新バージョンの作成（`supersedes` / `supersededBy`）で行い、旧版は履歴として保持。承認は `(id, version, contentHash)` に束縛する。Skillも同様に `version` と履歴（append-only）を持ち、`statusVersion` は楽観ロックに使う。

## Alternatives

| 代替 | 利点 | 不採用理由 |
| --- | --- | --- |
| 直接編集+Git履歴のみ | 単純 | 承認の束縛が曖昧、レコード単位の監査が難しい |
| 可変レコード+監査表 | クエリ簡単 | 改ざん・不整合、再現性 |
| 不変+バージョン（採用） | 監査、再現、競合解決 | レコード数増加 |

## Consequences

- 良い: 承認・失効・ロールバックが明確。並列更新を検出。
- 悪い: ストレージ増、検索時の最新版解決が必要。
- 対策: `supersededBy` インデックス、古い版は明示モードのみ。

## Security Considerations

- 内容変更で承認を無効化（ハッシュ束縛）。
- 履歴を削除しない（失効で対応）。
- 承認チェーンの改ざん検出。

## Reconsideration Conditions

- レコード数がストレージ問題になった場合（アーカイブ）。
- Git以外の共有バックエンドが必要になった場合。

## References

- `docs/specifications/data-contracts.md`
- `docs/specifications/skill-lifecycle.md`
