# ADR-0028: ローカル同期とバックアップはGitとSQLiteバックアップAPIで行う

| 項目 | 値 |
| --- | --- |
| Status | Proposed |
| Date | 2026-12-17 |
| Deciders | Lamy210 |
| Related | ADR-0004, ADR-0006, `docs/architecture/data-flow.md`, `docs/architecture/recovery.md` |

## Context

知識はGitで共有できるが、ローカルイベント、候補、セッション、利用履歴はSQLiteにしか存在しない。WALファイルを複数端末間で同期してはならない。ユーザーはクラウドサービスなしでバックアップ、復元、移行、災害復旧を行える必要がある。

## Decision

- 知識・Skill・ポリシー・承認: Gitのpush/pull。
- SQLite: `schnee backup` はSQLite Online Backup API（WAL整合）を使い、リポジトリ外またはユーザー指定ディレクトリへ保存する。`schnee restore` の後 `sync` と `index rebuild` を実行する。
- `schnee.db` と `-wal`/`-shm` を端末間で共有しない。
- 端末間のセッション移動は明示的なエクスポート/インポート（JSON）で行い、DBコピーを使わない。
- 組織同期（P1）は、認可と暗号化を備えた明示的プロトコルを使い、WALを同期しない。
- スキーマ移行は版管理し、既定は前方のみ。破壊的変更の前にはバックアップを必須とする。

## Alternatives

| 代替 | 利点 | 不採用理由 |
| --- | --- | --- |
| DBファイルをコピー | 単純 | WAL・ロック・不整合・破損 |
| DBをクラウド同期（Dropbox/iCloud等） | 便利 | 同時書込、WAL、破損 |
| すべてGit | 監査可能 | 巨大・バイナリ・機密 |
| SQLiteバックアップAPI + Git（採用） | 一貫性、オフライン、最小依存 | 2つの仕組み |
| libSQLレプリケーション | 組込み | 外部依存。P1以降のみ |

## Consequences

- 良い: 安全、オフライン、クラウド不要。
- 悪い: ユーザーがバックアップをスケジュールする必要。復元は手動。
- 対策: `doctor` によるリマインダー、RPO/RTOの文書化、検証コマンド。

## Security Considerations

- バックアップにはローカルイベント・セッションが含まれる: ファイル権限と任意の暗号化で保護する。
- バックアップをGitへコミットしない。
- 復元は整合性と承認ハッシュを検証する。

## Reconsideration Conditions

- 管理された同期製品が要件になった場合（P1の組織同期）。
- 採用ドライバーでSQLiteバックアップAPIに制限がある場合。

## References

- `docs/architecture/data-flow.md` 第5節
- `docs/architecture/recovery.md`
