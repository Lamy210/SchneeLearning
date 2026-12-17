## ADDED Requirements

### Requirement: SkillはAgent Skillsに準拠し、メタデータを分離する
`SKL-001` Skillは、標準frontmatterフィールド（`name`、`description`、任意で `license`、`compatibility`、`metadata`、`allowed-tools`）のみを持つ `SKILL.md` と、SchneeLearningメタデータ用の `schnee.skill.json` サイドカーを含まなければならない（SHALL）。`name` は標準の制約を満たさなければならない（SHALL）。ディレクトリ名一致はエクスポート時のレイアウトにのみ適用し、Git正本は `sk_<ULID>` とする。

#### Scenario: 有効なSkill
- **WHEN** `pdf-processing/SKILL.md` に `name: pdf-processing` でSkillを作成する
- **THEN** スキーマ検証に合格し、サイドカーが状態と来歴を保持する

#### Scenario: 不正な名前
- **WHEN** 名前に大文字、先頭ハイフン、連続ハイフンを含む
- **THEN** 明確なエラーで検証が失敗する

#### Scenario: 制御データを漏らさない
- **WHEN** Skillをエクスポートする
- **THEN** `SKILL.md` にSchneeLearningの承認・スコープ制御フィールドが含まれない

### Requirement: Skillの同一性は内容に基づく
`SKL-002` 各SkillはID、`lineageId`、単調増加のバージョン、`contentHash`、`statusVersion`、追記専用の履歴、および全ファイルとガバナンス項目を対象とする `ApprovalManifest` の digest を持たなければならない（SHALL）。

#### Scenario: 内容の変更
- **WHEN** `SKILL.md` または参照ファイルが変わる
- **THEN** `contentHash` が変わり、以前の承認は適用されなくなる

### Requirement: ライフサイクル遷移はガードされる
`SKL-003` 正式な遷移表の遷移のみを許可しなければならず（SHALL）、各遷移は必要な実行者とガードを持たなければならない（SHALL）。禁止遷移（例: Revoked→Active、Superseded→Active、新承認なしの Quarantined→Active）は拒否しなければならない（SHALL）。

#### Scenario: 失効Skillは再活性化できない
- **WHEN** Revoked→Active を試みる
- **THEN** 拒否され、新しいSkill IDが必要となる

#### Scenario: 検疫
- **WHEN** 外部Skillをインポートする
- **THEN** `Quarantined` で開始し、スクリプトは実行できない

#### Scenario: Activeには承認が必要
- **WHEN** 異なるハッシュに束縛された承認で PendingApproval→Active を試みる
- **THEN** 遷移が失敗する

### Requirement: 並行遷移は比較交換（CAS）を使う
`SKL-004` すべての遷移は `statusVersion` を検証し、原子的に増加させなければならない（SHALL）。敗者は再読込して再試行するか報告しなければならない（SHALL）。

#### Scenario: 二人の承認者
- **WHEN** 二人の承認者が同時に操作する
- **THEN** ちょうど一方の遷移が成功し、両方の判断が履歴に残る

#### Scenario: 古い書き手
- **WHEN** 書き手が古い `statusVersion` を使う
- **THEN** 更新が拒否される

### Requirement: 生成と承認を分離する
`SKL-005` Skill候補の生成者はR1/R2で承認してはならない（SHALL NOT）。独立レビューと人間承認は、身元と根拠付きで記録しなければならない（SHALL）。

#### Scenario: 自己承認
- **WHEN** 生成したのと同じエージェントがR2承認を試みる
- **THEN** 拒否される

### Requirement: ActiveのSkillのみエクスポート・ロードされる
`SKL-006` エクスポートは、スコープと権限検査を通過した `Active` のSkillのみを含み（SHALL）、マニフェスト（ID、版、ハッシュ、日時）を書き出さなければならない（SHALL）。未承認候補をクライアントの自動ロードディレクトリへ置いてはならない（SHALL NOT）。

#### Scenario: Candidateのエクスポート
- **WHEN** `Candidate` のエクスポートを要求する
- **THEN** スキップされ、報告される

#### Scenario: エクスポート後の失効
- **WHEN** エクスポート後にSkillが失効する
- **THEN** 対応クライアントではロード時再確認で拒否し、非対応クライアントでは制約を文書化する

#### Scenario: ドライラン
- **WHEN** `--dry-run` を使う
- **THEN** 予定ファイルを一覧表示し、書き込まない

### Requirement: 外部Skillはレビューまで未信頼である
`SKL-007` インポートしたSkillは、出所とコミットにピン留めし（SHALL）、静的検査（スクリプト、ネットワーク、動的コマンド、パストラバーサル、難読化、`allowed-tools`）、ライセンス検査、独立レビュー、人間承認を有効化前に受けなければならず（SHALL）、上流の更新を自動適用してはならない（SHALL NOT）。

#### Scenario: 悪意あるスクリプト
- **WHEN** Skillが環境変数を読み投稿するスクリプトを含む
- **THEN** 検疫が実行をブロックし、所見が報告される

#### Scenario: 上流の変更
- **WHEN** 上流リポジトリが変わる
- **THEN** ピン留め版が維持され、明示更新が新たなレビューを開始する

### Requirement: 依存と競合を検証する
`SKL-008` レジストリは依存の循環を拒否し（SHALL）、依存先がActiveでない場合に警告し（SHALL）、同一標準 `name` の2つのSkillが同時にActiveになるのを防がなければならない（SHALL）。

#### Scenario: 循環
- **WHEN** AがBを要求し、BがAを要求する
- **THEN** 登録が拒否される

#### Scenario: 名前の重複
- **WHEN** 2つのActiveなSkillが同じ標準名を持つ
- **THEN** 2つ目の有効化がブロックされる

### Requirement: 実行権限は承認と独立である
`SKL-009` Skillの `capabilities`（read-files、write-files、run-scripts、network、spawn-agents）は、権限ある者が独立に付与しなければならず（SHALL）、既定はなしで（SHALL）、サンドボックスと付与なしにスクリプトを実行してはならない（SHALL NOT）。

#### Scenario: 承認済みだが付与なし
- **WHEN** Skillが `Active` で `run-scripts` が付与されていない
- **THEN** スクリプトは実行されない

#### Scenario: 検疫中の権限
- **WHEN** Skillが `Quarantined` である
- **THEN** 以前の付与にかかわらず全権限が拒否される

### Requirement: 履歴は追記専用である
`SKL-010` Skillの履歴エントリは編集・削除してはならない（SHALL NOT）。

#### Scenario: 後の遷移
- **WHEN** Skillが PendingApproval から Active へ移る
- **THEN** 以前のエントリが残り、新しいエントリが追記される

### Requirement: Lifecycle is model-checked
`SKL-011` The skill lifecycle SHALL be tested with a model-based test derived from the formal transition table, including forbidden transitions, CAS races, approval/hash binding, and revocation precedence.

#### Scenario: Forbidden transition
- **WHEN** the model tries Revoked→Active
- **THEN** the implementation rejects it and the model confirms the rejection

#### Scenario: Revocation priority
- **WHEN** approval and revocation race in the model
- **THEN** revocation wins in every interleaving

### Requirement: Skill loading enforces revocation at runtime
`SKL-012` Executable skills SHALL be distributed through managed loading that revalidates validity and capabilities at load time and immediately before execution; native skills-directory export SHALL be a compatibility mode, and dangerous skills SHALL NOT be auto-exported to clients that cannot enforce revocation.

#### Scenario: Managed MCP load
- **WHEN** a skill is loaded through the managed MCP path
- **THEN** its status and capabilities are checked at load time

#### Scenario: Revoked between export and use
- **WHEN** a skill is revoked after export
- **THEN** execution-time revalidation rejects it

#### Scenario: Non-enforcing client
- **WHEN** the client cannot revalidate
- **THEN** executable or high-risk skills are not auto-exported and the limitation is reported

### Requirement: Approval decisions are reusable and idempotent
`SKL-013` Approval SHALL be keyed by `(manifestDigest, subjectEpoch, risk, requiredApproverRole)`, reused only while unchanged and unexpired, re-evaluated on change or epoch bump, and idempotent on retry; decision states SHALL be explicit.

#### Scenario: Unchanged subject
- **WHEN** the same subject is requested again in a new session
- **THEN** the existing approval is reused without another prompt

#### Scenario: Duplicate approval request
- **WHEN** the same approval request is retried
- **THEN** no second approval record is created

#### Scenario: Changed subject
- **WHEN** the manifest digest changes
- **THEN** a new approval is required
