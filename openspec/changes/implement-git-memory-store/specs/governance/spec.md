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
`GOV-002` 各承認/失効記録は `prevHash` と `hash` を含まなければならず（SHALL）、検証は改変・削除・並べ替えを検出しなければならない（SHALL）。追記は正本ref `refs/schnee/governance/<scopeKey>` へのCASで行い（SHALL。共通Gitディレクトリのロックは補助）、分岐を検出した場合は自動修復せず人間レビューへ回さなければならない（SHALL）。鍵なしハッシュは意図的な再計算を防げないため、真正性は署名付き記録/コミットまたはpush済み外部アンカーで補わなければならない（SHALL）。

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

### Requirement: ガバナンスチェーンの巻き戻しを検出する
`GOV-010` システムは、Gitの承認/失効チェーン先頭を `GovernanceWatermark` と比較しなければならず（SHALL）、後退を検出した場合は影響対象を隔離し、人間の明示確認まで有効化してはならない（SHALL）。水位は可能な場合push済みアンカーへミラーし（SHALL）、検証は同位置のハッシュ不一致による書換えを検出し（SHALL）、承認が存在するのに水位がない場合は既定で隔離しなければならない（SHALL）。水位は信頼レベル（`anchored`、`local-verified`、`unverified`）を持たなければならない（SHALL）: 既存Activeの読取・収集・検索は常に許可し、実行可能Skillのエクスポート、新規承認の有効化、組織同期には `anchored` または `local-verified` を要求する。

#### Scenario: 失効前のブランチへ切替
- **WHEN** 失効より前のブランチへ作業ツリーを切り替える
- **THEN** 水位が後退を検出し、対象は隔離されたままになる

#### Scenario: 古いバックアップの復元
- **WHEN** 古いバックアップを復元する
- **THEN** より新しい承認/失効が既知の対象は、検証されるまで隔離される

#### Scenario: 水位の削除
- **WHEN** ローカルDBと水位を削除するがGitに承認が存在する
- **THEN** 人間がチェーンを検証するまで対象は隔離される

#### Scenario: 同位置の書換え
- **WHEN** 水位位置のチェーンハッシュが異なる
- **THEN** 書換えとして隔離する

### Requirement: 承認マニフェストが全成果物を束縛する
`GOV-011` 承認は `ApprovalManifest` のダイジェストに束縛しなければならず（SHALL）、それは全成果物ファイルとガバナンス項目（スコープ、分類、実行権限、リスク、適用条件、非適用条件、依存、競合、サンドボックスプロファイル、失効参照、スコープ付与の権限/期限、ポリシーのルールダイジェスト）を対象とする。`artifactDigest` は対象種別ごとに定義し（知識は `statement` を含む、Skillは全ファイルのMerkle rootとlineage）、`version` は `manifestDigest` の対象外とし、対象項目のいずれかの変更は承認を無効化する（SHALL）。`contentHash`、`artifactDigest`、`manifestDigest` は異なる保証として文書化しなければならない（SHALL）。

#### Scenario: 同梱スクリプトの変更
- **WHEN** SKILL.md は変わらずスクリプトが変わる
- **THEN** マニフェストダイジェストが変わり、承認は無効になる

#### Scenario: スコープ・権限の変更
- **WHEN** スコープまたは実行権限が変わる
- **THEN** 再承認が必要になる

#### Scenario: バージョンのみの変更
- **WHEN** 内容が同一で version だけが増える
- **THEN** `manifestDigest` は変わらず、承認を再利用できる

### Requirement: ガバナンス書込は原子的である
`GOV-012` ガバナンスの決定は、単一のパス限定Gitコミットまたは完了マニフェストとして反映しなければならず（SHALL）、SQLiteキャッシュはGit成功後にのみ更新しなければならない（SHALL）。チェーン追記は正本ref `refs/schnee/governance/<scopeKey>` への expected old OID 付きCASで直列化しなければならず（SHALL）、同一承認の再適用は内容ハッシュ一致で冪等でなければならない（SHALL）。

#### Scenario: 部分失敗
- **WHEN** ファイル書込後にコミットが失敗する
- **THEN** 完了マニフェストが期待ファイルとダイジェストを記録し、再試行で冪等に完了する

#### Scenario: 並列Worktree
- **WHEN** 2つのWorktreeが同一チェーンへ追記する
- **THEN** 共有ロックまたはref CASが直列化し、両記録が順序どおり検証される

#### Scenario: ブランチ切替
- **WHEN** 別ブランチをチェックアウトする
- **THEN** 正本refのチェーン先頭は変わらない

### Requirement: 承認は期限と世代に束縛される
`GOV-013` 承認記録は `expiresAt`、`approvalEpoch`、`scopeKey` を含まなければならず（SHALL）、再利用は同一マニフェストダイジェスト、未期限切れ、現行epochを条件とする。通常の PendingApproval→Active 遷移は `approvalEpoch` を増やしてはならず（SHALL NOT）、検疫・失効・承認対象の変更は増やし、検疫解除後の有効化は新世代の承認を要求する（SHALL）。R2承認は `ApprovalBroker` の `HumanApprovalProof` を伴わなければならない（SHALL）。

#### Scenario: 期限切れ承認
- **WHEN** `expiresAt` を過ぎる
- **THEN** 再利用されない

#### Scenario: 検疫後
- **WHEN** 対象が検疫から解除される
- **THEN** 旧承認の世代は古く、新しい承認が必要になる

#### Scenario: 失効参照
- **WHEN** 失効後に新たに承認する
- **THEN** マニフェストに失効IDとハッシュが列挙される

### Requirement: ガバナンスのレイアウトはスコープ別である
`GOV-014` 承認、失効、マニフェスト、保留、監査先頭の記録は `.schnee/governance/<scopeKey>/` に置かなければならず（SHALL）、知識の版は版別のパスに保存し、版指定の失効が解決できなければならない（SHALL）。

#### Scenario: 版指定の失効
- **WHEN** 知識 `kn_x` の版3を失効させる
- **THEN** Gitツリー上で対応する版ファイルを特定できる

#### Scenario: スコープ分離
- **WHEN** 2つの組織が別のスコープキーを持つ
- **THEN** チェーンと水位は混ざらない

### Requirement: Principal issuance and the approval broker are owned here
`GOV-015` The governance module SHALL provide local operator principal issuance at `init`, a scoped event-ingest grant, an `ApprovalBroker` adapter for R2 human confirmation, and revocation handling for grants and broker keys.

#### Scenario: First run
- **WHEN** `schnee init` runs
- **THEN** a local operator principal and a narrowly scoped ingest grant are created without requiring a network

#### Scenario: R2 confirmation
- **WHEN** an R2 approval is requested
- **THEN** the broker performs an interactive human-presence confirmation and returns a signed proof

#### Scenario: Broker key revoked
- **WHEN** the broker key is revoked
- **THEN** proofs signed after revocation are rejected and affected approvals are re-reviewed
