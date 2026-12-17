# ADR-0008: 永続ジョブキューをSQLite上に実装する

| 項目 | 値 |
| --- | --- |
| Status | Proposed |
| Date | 2026-12-17 |
| Deciders | Lamy210 |
| Related | ADR-0004, ADR-0007, `docs/specifications/data-contracts.md` |

## Context

学習、インデックス更新、セッションチェックポイント、評価は非同期で実行され、クラッシュや並列ワーカーに耐える必要がある。インメモリキューはプロセス終了で失われる。

## Decision

SQLiteの `jobs` テーブルによる永続ジョブキューを実装する。状態: `pending → leased → running → succeeded | failed → dead_letter`、`canceled`。リース（owner + expiry + heartbeat）、指数バックオフ、最大試行、`idempotency_key` による冪等実行、優先度、`availableAt` による遅延。ワーカーはCLI（`schnee worker`）で、複数起動可能。

## Alternatives

| 代替 | 利点 | 不採用理由 |
| --- | --- | --- |
| インメモリ/EventEmitter | 単純・高速 | プロセス終了で消失、再起動不可 |
| 外部ブローカー（Redis, SQS等） | スケール、成熟 | 初期必須依存にできない（方針4） |
| OSのファイルロック+NDJSON | 依存なし | 状態管理・可視性・再試行が複雑 |
| SQLiteジョブキュー（採用） | 既存DBと同一トランザクション、永続、検査可能 | 高スループットには不向き（必要時分離） |

## Consequences

- 良い: イベント登録とジョブ登録を同一トランザクションで行える。障害後も再開。可視化が容易。
- 悪い: 高並列・高スループットでは競合。ポーリングの遅延。
- 対策: `BEGIN IMMEDIATE`、短いトランザクション、`busy_timeout`、優先度、バッチ取得。10並列セッション規模を目標。

## Security Considerations

- ジョブ payload に秘密を入れない（参照IDのみ）。
- ワーカーのリース取得は条件付きUPDATEで行い、二重実行を防ぐ。
- dead letterは検査可能にし、自動削除しない。

## Reconsideration Conditions

- スループットがSQLiteの限界（実測）を超えた場合。
- 複数マシンでの分散実行が必要になった場合。

## References

- `docs/specifications/data-contracts.md` 第10節
- `docs/architecture/data-flow.md`
