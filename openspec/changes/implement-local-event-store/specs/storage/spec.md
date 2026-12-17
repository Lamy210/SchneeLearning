## ADDED Requirements

### Requirement: イベントは追記専用かつ一意である
`DATA-010` ローカルイベントストアは、イベントを追記のみで保存し、その場で更新してはならない（SHALL NOT）。`event_key` の一意性を強制しなければならない（SHALL）。プロセスクラッシュ後もコミット済みイベントを失ってはならない（SHALL）。

#### Scenario: 重複イベント
- **WHEN** 同一の `event_key` を二度挿入する
- **THEN** 二度目は no-op となり、保存件数は変わらない

#### Scenario: コミット後のクラッシュ
- **WHEN** 挿入コミット後にプロセスがクラッシュする
- **THEN** 再起動後もイベントが存在する（WALリカバリ）

#### Scenario: 更新の試行
- **WHEN** アプリケーションコードがイベント行を更新しようとする
- **THEN** APIは更新操作を公開していない（設計上追記専用）

### Requirement: ジョブキューは永続的でリースされる
`DATA-011` ジョブは状態、試行回数、リース所有者/期限、優先度、実行可能時刻、冪等キーとともに永続化しなければならない（SHALL）。ワーカーは条件付き更新でリースを取得し、二つのワーカーが同時に同じジョブを実行してはならない（SHALL NOT）。

#### Scenario: 二人のワーカーが競合
- **WHEN** 二つのワーカーが同じ pending ジョブをリースしようとする
- **THEN** ちょうど一方が成功し、他方はジョブを得ない

#### Scenario: ワーカーのクラッシュ
- **WHEN** リース保持中にワーカーが停止する
- **THEN** リース期限後に別のワーカーが冪等に再実行する

#### Scenario: 再試行とdead letter
- **WHEN** ジョブが `maxAttempts` を超えて失敗する
- **THEN** `dead_letter` へ移り、検査可能なまま残る

#### Scenario: 遅延ジョブ
- **WHEN** `availableAt` が未来のジョブを登録する
- **THEN** その時刻より前にリースされない

### Requirement: スキーマは版管理され移行される
`DATA-012` データベースは適用済みマイグレーションを `schema_migrations` に記録し（SHALL）、前方マイグレーションのみ自動適用し（SHALL）、破壊的マイグレーションには検証済みバックアップを要求しなければならない（SHALL）。

#### Scenario: 新規データベース
- **WHEN** データベースを作成する
- **THEN** 全マイグレーションが適用され、スキーマ版が記録される

#### Scenario: 破壊的マイグレーション
- **WHEN** データを削除・書き換えるマイグレーションがある
- **THEN** 検証済みバックアップなしには実行を拒否する

### Requirement: ローカルデータは共有データと分離される
`DATA-013` `.schnee/local/` はSQLiteデータベースとローカル成果物を含み（SHALL）、Gitから除外され（SHALL）、承認済み知識の再構築に必須であってはならない（SHALL NOT）。

#### Scenario: Git status
- **WHEN** ローカルDBとWALが存在する
- **THEN** `git status` に表示されない

#### Scenario: ローカルデータの削除
- **WHEN** `.schnee/local/` を削除する
- **THEN** 承認済み知識・Skill・承認はGitから復元できる（イベントはバックアップを要する）

### Requirement: 保持と削除は明示的である
`DATA-014` イベント・セッションの保持は設定可能で既定値を文書化しなければならない（SHALL）。削除は明示的・監査可能で（SHALL）、承認や有効な知識を削除してはならない（SHALL NOT）。

#### Scenario: イベントの削除
- **WHEN** `schnee prune --before <date>` を実行する
- **THEN** 期限切れのローカルイベントと生ログのみが削除され、件数が報告される

#### Scenario: 保護レコード
- **WHEN** 削除処理が承認、有効な知識、キュー内ジョブに遭遇する
- **THEN** それらは削除されない

### Requirement: 並列アクセスは安全である
`DATA-015` ストアはWALモード、`busy_timeout`、短い `BEGIN IMMEDIATE` 書込トランザクション、プリペアドステートメントを使わなければならない（SHALL）。並列の読込と単一の書込でデータを破壊してはならない（SHALL NOT）。

#### Scenario: 並列セッション
- **WHEN** 10セッションが同時に読み書きする
- **THEN** 破損もコミット済み書込の消失もなく、busyエラーはタイムアウト内でリトライされる

#### Scenario: 長い学習トランザクション
- **WHEN** 学習ジョブが多数の行を書き込む
- **THEN** 短いトランザクションに分割し、他の書き込みを飢えさせない

### Requirement: バックアップは一貫し、復元可能である
`DATA-016` `schnee backup` はSQLiteバックアップAPI（または同等にWAL一貫した方法）を使い、整合性を検証しなければならない（SHALL）。`schnee restore` は置換前にバックアップを検証しなければならない（SHALL）。

#### Scenario: WALがある状態のバックアップ
- **WHEN** 書き込み中にバックアップする
- **THEN** 一貫したスナップショットで、`PRAGMA integrity_check` に合格する

#### Scenario: 復元
- **WHEN** 検証済みバックアップを復元する
- **THEN** データベースが開き、マイグレーションが整合し、`doctor` に合格する

### Requirement: Event append and job enqueue are atomic
`DATA-017` An event and its derived job SHALL be written in one SQLite transaction (or an outbox that is drained transactionally); a failure to enqueue SHALL NOT commit the event alone.

#### Scenario: Job insert fails
- **WHEN** the job insert fails inside the transaction
- **THEN** the event is not committed and the caller can retry

#### Scenario: Crash between writes
- **WHEN** the process crashes after commit
- **THEN** both the event and the job exist, or neither does

### Requirement: Job leases are fenced
`DATA-018` Each lease acquisition SHALL increment a fencing token; completion, failure, and heartbeat writes SHALL present the current token and SHALL be rejected for stale workers. All job-derived side-effect writes (candidates, knowledge, index updates) SHALL verify `(jobId, fencingToken)` in the same transaction or be rejected as stale generations.

#### Scenario: Stale worker returns
- **WHEN** worker A's lease expired and worker B took over, then A tries to complete
- **THEN** A's write is rejected because its fencing token is stale

#### Scenario: Renewed lease
- **WHEN** the current worker heartbeats
- **THEN** the token remains valid and the lease extends

#### Scenario: Stale side effect
- **WHEN** a stale worker tries to write a candidate after another worker took over
- **THEN** the side-effect write is rejected
