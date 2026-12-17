## ADDED Requirements

### Requirement: 承認済み知識はGitが正本である
`GOV-001` 承認済みの知識、Skill、ポリシー、承認/失効記録は `.schnee/` 配下に1レコード1ファイルの決定的なJSON/Markdownで保存しなければならず（SHALL）、Gitがそれらの状態の正本でなければならない（SHALL）。

#### Scenario: SQLiteの再構築
- **WHEN** ローカルSQLiteデータベースを削除する
- **THEN** 承認済み知識・Skill・ポリシー・承認状態がGitから再構築される

#### Scenario: 決定的シリアライズ
- **WHEN** 同一レコードを二度書き込む
- **THEN** バイト列と `contentHash` が同一になる

#### Scenario: ローカル専用データ
- **WHEN** イベント・候補・インデックスが存在する
- **THEN** それらはGitに書き込まれない

### Requirement: 承認・失効記録は追記専用で連鎖する
`GOV-002` 各承認/失効記録は `prevHash` と `hash` を含まなければならず（SHALL）、検証は改変・削除・並べ替えを検出しなければならない（SHALL）。追記はスコープ別チェーンの排他制御（SQLite排他またはGit ref CAS）で行い（SHALL）、分岐を検出した場合は自動修復せず人間レビューへ回さなければならない（SHALL）。鍵なしハッシュは意図的な再計算を防げないため、真正性は署名付き記録/コミットまたはpush済み外部アンカーで補わなければならない（SHALL）。

#### Scenario: フィールドの改変
- **WHEN** 承認記録の1フィールドを編集する
- **THEN** `schnee gov verify-audit` がハッシュ不一致を報告し、該当知識が隔離される

#### Scenario: 記録の削除
- **WHEN** 中間の記録を削除する
- **THEN** チェーン検証が失敗する

#### Scenario: 正常なチェーン
- **WHEN** 記録が未改変である
- **THEN** 検証が成功し、先頭ハッシュを報告する

#### Scenario: 並行追記
- **WHEN** 二つのプロセスが同じチェーン末尾へ追記する
- **THEN** 排他ロックが直列化し、両記録が順序どおり検証される

#### Scenario: 分岐の検出
- **WHEN** 二つの記録が同じ `prevHash` を持つ
- **THEN** 検証は失敗し、自動書換は行わず人間レビューを要求する

#### Scenario: チェーン全体の再計算
- **WHEN** リポジトリ書込権限を持つ攻撃者が鍵なしチェーン全体を再計算する
- **THEN** その限界が文書化され、署名付き記録/コミットまたは外部アンカーで検出する

### Requirement: 承認は内容に束縛される
`GOV-003` 承認は対象のID、バージョン、`contentHash` に束縛しなければならない（SHALL）。知識やSkillの内容を変更した場合、承認は無効化されなければならない（SHALL）。

#### Scenario: 承認後の内容変更
- **WHEN** 承認済みの知識レコードを変更する
- **THEN** 承認済みとしては扱われず、再承認が必要になる

### Requirement: 失効は優先される
`GOV-004` 失効は、読み取り時に承認、キャッシュ、インデックスエントリ、スナップショット参照より優先しなければならない（SHALL）。

#### Scenario: 失効したSkillへの参照
- **WHEN** セッションスナップショットが失効済みSkillを参照している
- **THEN** 参照は無効化され、Skillはロードされない

#### Scenario: 承認と失効の競合
- **WHEN** 承認と失効が同時に実行される
- **THEN** 失効が勝ち、承認は失敗する

### Requirement: 同期がGitとSQLiteを照合する
`GOV-005` 起動時および `schnee sync` は、Gitツリーを走査し、内容ハッシュをSQLiteキャッシュと比較し、失効を最初に適用し、インデックスを再構築または更新しなければならない（SHALL）。

#### Scenario: ブランチ切替
- **WHEN** 異なる知識を持つブランチへ作業ツリーを切り替える
- **THEN** 同期が追加/削除を検出し、インデックスを更新する

#### Scenario: 改ざんされたキャッシュ
- **WHEN** SQLiteは有効と主張するがGitでは失効している
- **THEN** Gitが勝ち、キャッシュが修正される

#### Scenario: 部分的な書込
- **WHEN** 承認記録は書かれたが知識ファイルは書かれていない
- **THEN** 「承認済み・未反映」としてマークされ、冪等に完了できる

### Requirement: Git書込はパス限定かつ原子的である
`GOV-006` ファイル書込は一時ファイル+renameを使わなければならず（SHALL）、コミットはパス限定（`git commit --only -- <paths>`）であるべきで（SHOULD）、無関係な変更をstage・commitしてはならない（SHALL NOT）。

#### Scenario: 並列エージェントのステージ済み変更
- **WHEN** エージェントがSchneeLearningのレコードをコミットする
- **THEN** 他のステージ済みファイルはステージされたまま変更されない

#### Scenario: 書込中のクラッシュ
- **WHEN** 書込の途中でプロセスが停止する
- **THEN** 一時ファイルのみが残り、読み手はそれを無視する

### Requirement: Gitは秘密や生のセッションログを保持しない
`GOV-007` Git管理下のSchneeLearningファイルは D3 の秘密や生のセッション記録を含んではならず（SHALL NOT）、書込前スキャンで強制されなければならない（SHALL）。

#### Scenario: 知識本文に秘密
- **WHEN** 知識レコードに秘密が含まれうる
- **THEN** 書込はブロックまたは除去され、イベントが報告される

### Requirement: 知識レコードは安全に移行される
`GOV-008` Gitレコードは `schemaVersion` を持たなければならず（SHALL）、読み手は旧版を扱え（SHALL）、移行は可逆またはバックアップ付きでなければならない（SHALL）。

#### Scenario: 古いレコード
- **WHEN** schemaVersion 1 のレコードを schemaVersion 2 の読み手が読む
- **THEN** メモリ上で移行するか移行が必要と報告し、データを失わない

### Requirement: バックアップと復元はGit管理状態を対象とする
`GOV-009` `schnee backup` は知識状態を含めるか、Gitからの再構築方法を文書化しなければならない（SHALL）。復元は承認チェーンを検証しなければならない（SHALL）。

#### Scenario: 復元の検証
- **WHEN** バックアップを復元する
- **THEN** 承認チェーンが検証され、`doctor` に合格する

### Requirement: Governance chain rollback is detected
`GOV-010` The system SHALL compare the Git approval/revocation chain head with a `GovernanceWatermark` and, on regression, SHALL quarantine affected subjects and require explicit human confirmation before activation. The watermark SHALL be mirrored to a pushed anchor when available; verification SHALL detect same-position rewrites by hash mismatch; and a missing watermark with existing approvals SHALL quarantine by default.

#### Scenario: Branch switch to an older state
- **WHEN** the working tree is switched to a branch from before a revocation
- **THEN** the watermark detects the regression and the affected subject remains quarantined

#### Scenario: Restored backup
- **WHEN** an old backup is restored
- **THEN** subjects with newer known approvals or revocations are quarantined until verified

### Requirement: Approval manifests bind all artifacts
`GOV-011` An approval SHALL bind an `ApprovalManifest` digest covering every artifact file and the governance fields (scope, classification, capabilities, risk, appliesWhen, notAppliesWhen, requires, conflictsWith, sandbox profile, revocation refs, grant actions/expiry for scope grants, and policy rules digest for policies). `artifactDigest` SHALL be defined per subject type, and any change SHALL invalidate the approval.

#### Scenario: Bundled script changed
- **WHEN** a script changes but SKILL.md does not
- **THEN** the manifest digest changes and the approval is invalid

#### Scenario: Scope or capability changed
- **WHEN** the scope or capabilities change
- **THEN** re-approval is required

### Requirement: Governance writes are atomic
`GOV-012` A governance decision SHALL be materialized as a single path-limited Git commit or a completion manifest; the SQLite cache SHALL be updated only after Git succeeds, and chain appends SHALL be serialized by a lock in the common Git directory or a Git ref CAS.

#### Scenario: Partial failure
- **WHEN** the commit fails after files are written
- **THEN** a pending manifest records expected files and digests, and retry completes idempotently

#### Scenario: Parallel worktrees
- **WHEN** two worktrees append to the same chain
- **THEN** the shared lock or ref CAS serializes them and both records verify in order

#### Scenario: Watermark deleted
- **WHEN** the local database and watermark are deleted but approvals exist in Git
- **THEN** affected subjects are quarantined until a human verifies the chain

#### Scenario: Same-position rewrite
- **WHEN** the chain at the watermark position has a different hash
- **THEN** it is treated as a rewrite and quarantined

### Requirement: Approvals expire and are epoch-bound
`GOV-013` Approval records SHALL include `expiresAt`, `subjectEpoch`, and `scopeKey`; reuse SHALL require the same manifest digest, an unexpired approval, and the current epoch; activation after quarantine SHALL require an approval of a newer epoch.

#### Scenario: Expired approval
- **WHEN** an approval is past `expiresAt`
- **THEN** it is not reused

#### Scenario: After quarantine
- **WHEN** a subject is cleared from quarantine
- **THEN** the old approval's epoch is stale and a new approval is required

#### Scenario: Revocation reference
- **WHEN** a new approval follows a revocation
- **THEN** its manifest lists the revocation id and hash

### Requirement: Governance layout is scope-addressed
`GOV-014` Approval, revocation, manifest, pending and audit-head records SHALL live under `.schnee/governance/<scopeKey>/`, and knowledge versions SHALL be stored at version-specific paths so version-scoped revocations resolve.

#### Scenario: Version-specific revocation
- **WHEN** revocation targets knowledge `kn_x` version 3
- **THEN** the corresponding version file is identifiable in the Git tree

#### Scenario: Scope isolation
- **WHEN** two organizations have separate scope keys
- **THEN** their chains and watermarks do not mix
