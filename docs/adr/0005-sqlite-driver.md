# ADR-0005: SQLiteドライバーをポート化し `node:sqlite` を既定とする

| 項目 | 値 |
| --- | --- |
| Status | Proposed |
| Date | 2026-12-17 |
| Deciders | Lamy210 |
| Related | ADR-0002, ADR-0004, `docs/research/technology-selection.md` |

## Context

SQLiteは本製品の中核。Node 24は `node:sqlite`（Stability 1.2, Release Candidate）を標準搭載し、ローカル環境（Node 24.18.0）で FTS5（unicode61/trigram）と `loadExtension`（`allowExtension`）が動作することを確認した。Bunは `bun:sqlite` を持つ。`better-sqlite3` 13.2.0 は成熟しているがネイティブビルド（prebuiltあり）が必要。`@libsql/client` は非同期でクラウド/レプリカ機能を持つ。

## Decision

`SqliteDriver` ポートを定義し、P0の既定は `node:sqlite`。Bun実行時は `bun:sqlite`。適合テスト（FTS5、トランザクション、WAL、busy_timeout、BLOB、拡張ロード）を共通化し、性能・機能不足が実測で判明した場合は `better-sqlite3` アダプターを追加する。

## Alternatives

| 代替 | 利点 | 不採用理由 |
| --- | --- | --- |
| `better-sqlite3` | 成熟、高速、`transaction()` | ネイティブ依存。Nodeバージョン更新時のABI。ただし代替として保持 |
| `node:sqlite`（採用） | 追加依存ゼロ、Node標準、FTS5確認済み | Stability 1.2でAPIが変わりうる |
| `bun:sqlite` | Bunで高速 | Bun専用。既定にはできない |
| `@libsql/client` | 非同期、レプリカ、HTTP | 外部/クラウド前提、初期要件に不要 |

## Consequences

- 良い: インストールが軽い。ネイティブビルドなし。代替可能。
- 悪い: `node:sqlite` に `transaction()` ヘルパーがない → 自前のトランザクションラッパーを用意。API変更の追従。
- 対策: Nodeバージョンを固定し、適合テストをCI/ローカルで実行。

## Security Considerations

- `loadExtension` は明示的に許可した場合のみ。既定で無効。
- SQLは必ずプレースホルダを使用し、文字列連結しない。
- DBファイルとWALの権限をユーザーのみに制限する。

## Reconsideration Conditions

- `node:sqlite` がAPI破壊的変更を行う、または性能がSLOを満たせない場合。
- Bunが標準サポート対象になった場合。

## References

- https://nodejs.org/docs/latest-v24.x/api/sqlite.html
- `docs/research/technology-selection.md` 第3節
