# ADR-0004: GitとSQLiteの責務を分離する

| 項目 | 値 |
| --- | --- |
| Status | Proposed（確定方針: Local FirstでGitとSQLiteを活用） |
| Date | 2026-12-17 |
| Deciders | Lamy210 |
| Related | ADR-0006, ADR-0014, ADR-0028, `docs/architecture/data-flow.md` |

## Context

承認済み知識はチームで共有・レビュー・監査される必要がある。一方、イベント、候補、セッション、ジョブ、検索インデックスは高頻度で更新され、個人の作業状態を含む。両方を同じ保存先に置くと、Git履歴の汚染、機密混入、SQLiteの共有問題が起きる。

## Decision

- **Git**: 承認済み知識、承認済みSkill、共有ポリシー、知識の変更履歴、承認・失効記録、共有可能なメタデータ、任意の検証証跡。
- **SQLite**: ローカルイベント、学習候補、セッション情報、永続ジョブキュー、検索インデックス、評価結果、ローカル利用履歴、キャッシュ。
- Gitを承認状態の正本とし、SQLiteは再構築可能な派生＋ローカル専用データ。SQLiteにしかない承認状態を作らない。
- WALファイルを端末間で同期しない。

## Alternatives

| 代替 | 利点 | 不採用理由 |
| --- | --- | --- |
| すべてGit | 監査性、共有 | 大量イベント・索引・機密で非現実的。履歴汚染 |
| すべてSQLite | 高速、単純 | チーム共有・PRレビュー・監査ができない |
| SQLiteをGitにコミット | 単一共有 | WAL、バイナリ、競合、機密で危険 |
| 外部DB（Postgres等） | スケール | 初期必須依存にできない（方針4） |
| 専用ベクトルDB | 検索性能 | 同上、P2まで不要 |

## Consequences

- 良い: 共有とローカル高速処理の分離。承認はレビュー可能。索引は破棄可能。
- 悪い: 同期・照合・不整合処理が必要。
- 対策: 起動時照合、内容ハッシュ、冪等キー、パス限定コミット、バックアップ手順。

## Security Considerations

- Gitに生セッションログ・認証情報を置かない。
- 承認記録は追記専用＋ハッシュチェーン。
- SQLite改ざんはGit正本との照合で検出する。
- `.schnee/local/` を `.gitignore` に必須登録。

## Reconsideration Conditions

- 複数端末同期が必須になり、Gitだけでは不足する場合（→ ADR-0028の見直し）。
- SQLiteの性能限界で別ストアが必要になった場合。

## References

- `docs/specifications/data-contracts.md`
- `docs/architecture/data-flow.md`
