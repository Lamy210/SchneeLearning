# Skillライフサイクル仕様（SchneeSkill）

| 項目 | 値 |
| --- | --- |
| Status | Proposed |
| Version | 0.1 |
| Date | 2026-12-17 |
| Related | ADR-0011, ADR-0012, ADR-0013, ADR-0014, ADR-0015 |
| Requirements | SKILL-001〜SKILL-0xx |

## 1. 目的

Agent Skills標準と互換なSkillを、自動生成・取込・評価・承認・進化・失効まで一貫して管理する。未承認のSkillがエージェントにロードされることを防ぎ、外部Skillのコードを信頼しない。

## 2. Agent Skills互換性

標準（agentskills.io）の `SKILL.md` は YAML frontmatter（`name`, `description`, 任意で `license`, `compatibility`, `metadata`, `allowed-tools`）とMarkdown本文からなる。

| ID | 要件 |
| --- | --- |
| SKILL-001 | `SKILL.md` には標準フィールドのみを書く。SchneeLearning独自のメタデータは `schnee.skill.json` サイドカーに分離し、標準形式と混同しない。 |
| SKILL-002 | `name` は標準の制約（1-64文字、小文字英数字とハイフン、先頭末尾ハイフン不可、連続ハイフン不可）に従う。ディレクトリ名一致は**エクスポート時**のレイアウト（`<name>/SKILL.md`）に適用し、Git正本のディレクトリは `sk_<ULID>` とする。標準バリデータはエクスポート物に対して実行する。 |
| SKILL-003 | `description` は「何をするか」「いつ使うか」を含め、1024文字以内とする。 |
| SKILL-004 | 標準の `metadata` には SchneeLearning の制御情報を入れない（他クライアントに意味不明な制御を漏らさない）。 |
| SKILL-005 | インポート時は frontmatter をスキーマ検証し、未知フィールドを保持したまま `extensions` に記録する。 |
| SKILL-006 | エクスポート時は `Active` のSkillのみを書き出す。管理型MCPロード（ロード時に失効・権限を強制）を既定とし、ネイティブSkillsディレクトリへの直接エクスポートは互換モードとして分離する。 |

### 2.1 ディレクトリ構成（Git正本）

```text
.schnee/skills/<skill-id>/
├── SKILL.md              # Agent Skills標準（Activeのみクライアントへエクスポート）
├── schnee.skill.json     # SchneeLearning独自メタデータ（状態・根拠・権限・履歴）
├── references/          # 任意
├── scripts/             # 任意。実行権限は別途
└── assets/              # 任意
```

`<skill-id>` は `sk_<ULID>`。`SKILL.md` の `name`（kebab-case）は表示用で、IDとは別。

## 3. SkillRecord（独自メタデータ）

`docs/specifications/data-contracts.md` に正式スキーマ。必須概念:

- 識別: `id`, `name`, `version`（意味的バージョンとは別の単調増加整数）, `contentHash`
- 状態: `status`, `statusVersion`（CAS用）, `statusChangedAt`
- 適用: `scope`, `appliesWhen[]`, `notAppliesWhen[]`, `requires[]`, `conflictsWith[]`
- 実行: `capabilities[]`（read-file, run-script, network など）, `risk`, `sandboxProfile`
- 根拠: `provenance{ eventIds[], knowledgeIds[], commits[], changes[] }`
- 品質: `validation{ schema, evidence, tests, lastRunAt, result }`, `review{ reviewer, decision, at, rationale }`, `approvalRef`
- 履歴: `history[]`（append-only: 状態、版、内容ハッシュ、実行者、理由）
- 言語: `languages[]`, `translations[]`（原文保持）

**バージョンモデル**: `SkillRecord` はバージョンごとの不変レコードであり、`lineageId` が同一Skillの系譜を表す。状態機械は各レコードに適用され、同一lineageで `Active` は高々1つである。更新・統合・ロールバックは新バージョンのレコードを作成し、新バージョンが `Active` になった同一トランザクションで旧バージョンを `Superseded` にする（原子的置換、SKILL-INV-13）。

## 4. 必須機能

| 機能 | P0 | P1 | 要件ID |
| --- | --- | --- | --- |
| 自動生成 | - | ○ | SKILL-010 |
| 既存Skillの取込 | ○ | - | SKILL-011 |
| 外部OSS Skillの登録 | ○（登録・検疫） | ○（レジストリ） | SKILL-012 |
| 検索 | ○ | - | SKILL-013 |
| 適用条件・非適用条件 | ○ | - | SKILL-014 |
| 依存関係管理 | ○（記録・循環検出） | ○（解決） | SKILL-015 |
| バージョン管理 | ○ | - | SKILL-016 |
| 重複検出 | ○ | - | SKILL-017 |
| 矛盾検出 | ○ | - | SKILL-018 |
| 品質評価 | ○（基本） | ○（回帰） | SKILL-019 |
| 独立レビュー | ○ | - | SKILL-020 |
| 人間承認 | ○ | - | SKILL-021 |
| 更新・統合 | ○ | ○ | SKILL-022 |
| 無効化・取消 | ○ | - | SKILL-023 |
| ロールバック | ○ | - | SKILL-024 |
| 利用履歴 | ○ | - | SKILL-025 |
| 効果測定 | - | ○ | SKILL-026 |

- SKILL-010: 自動生成の候補は `Captured` から入り、自動で `Active` にならない。
- SKILL-012: 外部Skillは検疫（`Quarantined`）から開始し、スクリプト・動的コマンド・外部通信・権限要求を静的検査する。
- SKILL-015: `requires[]` は lineageId へ解決し、その系譜の Active 版を参照する。循環検出も lineage 単位で行う。未解決依存がある間はロード時に警告し、実行しない。
- SKILL-019: 評価は適用タスクの成否、非適用タスクへの誤適用、回帰を含む。

## 5. 状態モデル

```mermaid
stateDiagram-v2
    [*] --> Captured
    Captured --> Candidate: classify / normalize
    Captured --> Quarantined: external/imported
    Quarantined --> Candidate: static checks passed
    Quarantined --> Revoked: malicious/unrecoverable
    Candidate --> Validating: submit
    Validating --> PendingReview: validation passed
    Validating --> Candidate: fixable failure
    Validating --> Rejected: unfixable/invalid
    PendingReview --> PendingApproval: independent review approved
    PendingReview --> Candidate: changes requested
    PendingApproval --> Active: human/authorized approval
    PendingApproval --> Rejected: rejected
    Active --> Quarantined: incident signal
    Quarantined --> Active: cleared + new approval
    Active --> Superseded: replacement activated
    Active --> Deprecated: no longer recommended
    Active --> Revoked: revocation
    Deprecated --> Archived
    Deprecated --> Revoked: incident/revocation
    Deprecated --> Quarantined: incident signal
    Superseded --> Archived
    Revoked --> Archived
    Rejected --> Archived
```

### 5.1 正式な状態遷移表

凡例: A=自動システム, R=レビュー担当（独立）, H=人間/権限者, S=セキュリティ管理者。`CAS` は `statusVersion` 一致を必須とする。

| # | From → To | 実行者 | ガード | 副作用 |
| --- | --- | --- | --- | --- |
| T01 | （なし）→ Captured | A | 学習/取込がSkill候補を生成 | レコード作成、根拠保存 |
| T02 | Captured → Candidate | A | スキーマ正規化、種別分類 | 候補ID付与 |
| T03 | Captured → Quarantined | A | 外部/インポート由来 | スクリプト実行禁止、検疫理由 |
| T04 | Quarantined → Candidate | A + R | 静的検査通過（危険パターン、外部通信、権限） | 検査結果保存 |
| T05 | Quarantined → Revoked | S | 悪意または回復不能 | 根拠保存、通知 |
| T06 | Candidate → Validating | A | 必須フィールド、根拠≥1 | 検証ジョブ |
| T07 | Validating → PendingReview | A | スキーマ、根拠、基本テスト合格 | レビュー依頼 |
| T08 | Validating → Candidate | A | 修正可能な不合格 | 理由保存 |
| T09 | Validating → Rejected | R/H | 修正不能・重複・低価値 | 理由、却下者 |
| T10 | PendingReview → PendingApproval | R | 独立レビュー承認（生成者と別人/別エージェント） | レビュー記録 |
| T11 | PendingReview → Candidate | R | 変更要求 | コメント |
| T12 | PendingApproval → Active | H（R2）/ A（R0/R1ポリシー） | 承認が `ApprovalManifest.manifestDigest` に束縛、リスクに応じた承認者、R2は `HumanApprovalProof` 必須 | 承認記録、索引更新、エクスポート許可。`approvalEpoch` は変更しない |
| T13 | PendingApproval → Rejected | H | 拒否 | 理由 |
| T14 | Active → Quarantined | A/S | インシデント、失効、依存失効、ハッシュ不一致 | 即時ロード停止、通知 |
| T15 | Quarantined → Active | H + S | 原因解決、**新規**承認（旧承認は無効） | 新承認、監査 |
| T16 | Active → Superseded | A | 置換先の新バージョンが承認済みで、同一トランザクション内で旧版をSupersededにし新版をActiveにする（原子的置換） | 参照誘導、旧版はロード不可 |
| T17 | Active → Deprecated | H | 非推奨化 | 新規ロード停止。既エクスポート分はTTL付きマニフェストで管理し、再ロードしない |
| T18 | Active → Revoked | H/S | ポリシー・ユーザー・セキュリティ判断 | 即時無効、監査 |
| T19 | Deprecated → Archived | A | 猶予期間経過 | 検索対象外（履歴は保持） |
| T20 | Superseded → Archived | A | 置換完了 | 同上 |
| T21 | Revoked → Archived | A | 保持期間経過 | 監査記録は残す |
| T22 | Rejected → Archived | A | 保持期間経過 | 同上 |
| T23 | Deprecated → Revoked | H/S | インシデント・ポリシー・ユーザー要求 | 即時無効、監査 |
| T24 | Deprecated → Quarantined | A/S | 不審シグナル | 即時ロード停止、調査 |

**失効優先**: `Deprecated` の猶予期間中でも、失効・隔離は即時に行う（INV-06）。

**禁止遷移（例）**: Revoked→Active、Superseded→Active、PendingApproval→Active（承認者不一致）、Quarantined→Active（新承認なし）、任意→Active（CAS不一致）。

### 5.2 不変条件

| ID | 不変条件 |
| --- | --- |
| SKILL-INV-01 | `Active` のSkillのみがクライアントへエクスポート・ロードされる。 |
| SKILL-INV-02 | 承認は `ApprovalManifest.manifestDigest`（全成果物ファイル + scope + classification + capabilities + risk + appliesWhen + notAppliesWhen + requires + conflictsWith + sandboxProfile + 失効参照）に束縛され、いずれかの変更で自動無効。`version` は承認記録に保存するが、`manifestDigest` が同一なら再利用キーは同一とする（SKILL-050）。 |
| SKILL-INV-03 | `Revoked` は終端。再有効化は新IDのSkillとしてのみ。 |
| SKILL-INV-04 | 状態遷移は `statusVersion` のCASで行い、並行遷移の敗者は再読込する。 |
| SKILL-INV-05 | 生成者と R1/R2 の承認者を分離する（同一エージェント不可）。R2ではレビュー担当と承認者も分離する（単一ユーザー環境は例外として理由を記録）。 |
| SKILL-INV-06 | 失効はキャッシュ・セッション参照・エクスポート済みコピーより優先され、ロード時に再確認される。 |
| SKILL-INV-07 | `Quarantined` はスクリプト実行・ネットワーク・ツール権限をすべて拒否する。 |
| SKILL-INV-08 | 実行権限（capabilities）は状態遷移と独立に付与され、承認だけでは実行できない。 |
| SKILL-INV-09 | 履歴は追記専用で、過去の状態・承認を書き換えない。 |
| SKILL-INV-10 | 依存先の lineage に Active 版がないなら、依存元はロード時に警告し、実行しない。 |
| SKILL-INV-11 | 同一 `name`（標準）の重複は検出し、同時にActiveにできない。同一lineageの原子的置換中は例外とする。 |
| SKILL-INV-13 | `SkillRecord` はバージョン単位の不変レコードで、同一 `lineageId` の `Active` は高々1つ。置換は原子的に行い、途中状態を永続化しない。 |
| SKILL-INV-12 | 外部Skillのスクリプトは、明示的な `capabilities` 付与とサンドボックスなしに実行されない。 |

### 5.3 競合と承認の競合

- 二人の承認者が同時に承認: CASで一方のみ成功。承認記録は両方残し、有効なのはCAS成功のみ。
- レビュー中に内容が変更: `contentHash` 不一致でレビュー・承認を無効化し、`Candidate` へ戻す。
- 失効と承認の競合: 失効を優先する（失効は状態を `Revoked` へ強制し、承認は失敗）。
- エクスポートと失効の競合: ロード時に再確認するため、エクスポート済みコピーは使用時に拒否される（クライアントが再確認をサポートする場合）。未サポートのクライアントには既知の制約として明記する。

## 6. ロールバック

- 「以前の版へ戻す」は、過去の承認済み内容から**新しい版**を作成し、 `Active` への遷移を新承認で行う。
- `Superseded`/`Revoked` の旧レコードを直接 `Active` に戻さない。
- ロールバックの理由、対象版、承認者を履歴に残す。

## 7. 外部Skillの取込

| 段階 | 内容 |
| --- | --- |
| 1. Intake | ソースURL/SHA/Gitコミット、ライセンス、ハッシュを記録。 |
| 2. Quarantine | 実行禁止、ファイル一覧、サイズ上限。 |
| 3. Static analysis | スクリプト、`allowed-tools`、ネットワーク、動的コマンド、難読化、パス traversal、危険API。 |
| 4. License check | 互換性と帰属。互換性がなければ登録しない。 |
| 5. Content review | 人間/独立エージェントが本文とスクリプトをレビュー。 |
| 6. Approval | R2（人間）。実行権限は別途最小付与。 |
| 7. Pin | 上流が変わっても自動更新せず、明示更新のみ。 |

- SKILL-030: 外部Skillを自動更新しない。更新は新バージョンとして再検疫・再承認する。
- SKILL-031: 上流のライセンス・作者・出所を保持し、削除しない。

## 8. 未承認候補の出力禁止

- SKILL-040: `Captured`, `Candidate`, `Validating`, `PendingReview`, `PendingApproval`, `Quarantined`, `Deprecated`, `Superseded`, `Revoked` のSkillを、Claude Code / OpenCode が自動ロードするディレクトリへ書き出してはならない。
- SKILL-041: エクスポート先はクライアント設定で明示されたディレクトリのみとし、シュミレーション（`--dry-run`）で一覧を確認できる。
- SKILL-042: エクスポートにはマニフェスト（Skill ID、版、ハッシュ、日時）を付け、クライアント側で照合できるようにする。

## 8.1 承認の再利用と冪等性

- SKILL-050: 承認キーは `(manifestDigest, approvalEpoch, risk, requiredApproverRole)` で一意化し、同一キーへの再承認要求を抑止する。`approvalEpoch` は対象レコードが保持する単調増加カウンタで、検疫・失効・承認対象の変更・承認無効化でのみ増加する（通常のActive化では増えない）。
- SKILL-051: `manifestDigest` が不変で有効期限内の承認は、新しいセッション・クライアントでも再利用する。成果物・スコープ・権限・リスク・適用条件が変わった場合のみ再評価する。
- SKILL-052: 承認操作は冪等である。同一リクエストの再送は同一結果を返し、承認記録を二重作成しない。
- SKILL-053: 承認状態を `approved` / `rejected` / `conflict` / `expired` / `revoked` として明示し、競合時は正準リゾルバーと人間レビューに従う。
- SKILL-054: 人間のみが判断できる事項（R2、実行権限、ポリシー、機密区分）と、AIが判断できる事項（R1の独立レビュー、R0の決定的再検証）を分離する。AIは自分の生成物を承認できない。
- SKILL-055: 外部の決裁記録（Paperclip等）と関連付ける場合、外部IDのみを保持し、外部システムへの必須依存を持たない。

## 8.2 クライアントの再確認限界

- **管理型ロード**（Schnee がロード直前・実行直前に再検証する経路）は、失効・承認期限・エポック変化・ガバナンス失効・権限・成果物ハッシュを強制できる。ここが失効を保証できる唯一の経路である。
- **ネイティブ Agent Skills エクスポートは互換モード**である。`SKILL.md` には標準 frontmatter しか書かないため（SKILL-004）、クライアントは SchneeLearning の状態・承認・失効を見られない。マニフェスト（SKILL-042）によるハッシュ照合はできるが、**失効の強制はクライアント依存**であり、Schnee は再確認できないクライアントへ危険な Skill を自動エクスポートしない（SKL-012）。
- エクスポート済みコピーは古くなりうるため、エクスポートは `Active` かつ認可済みの Skill に限定し、対象から外れたファイルはマニフェストに基づいて削除する。`verifySkillExport` はマニフェストとの一致のみを検査し、失効は検査できない。
- クライアント側で再確認できないことを前提に、実行権限は最小付与とし、失効後は次回のエクスポート/クリーンアップでコピーを除去する。

## 9. 受入条件

| ID | 条件 |
| --- | --- |
| SKILL-AC-01 | 不正遷移（例: Revoked→Active）が拒否される。 |
| SKILL-AC-02 | 並行承認で有効な承認が1つだけになる。 |
| SKILL-AC-03 | 内容変更で承認が無効になる。 |
| SKILL-AC-04 | 未承認Skillがクライアントの自動ロードパスに存在しない。 |
| SKILL-AC-05 | 外部Skillのスクリプトが承認と権限付与なしに実行されない。 |
| SKILL-AC-06 | 失効Skillが既存セッションからもロードされない（再確認）。 |
| SKILL-AC-07 | SKILL.md が標準スキーマ（`skills-ref validate` 相当）に適合する。 |
| SKILL-AC-08 | 依存循環が拒否される。 |

## 10. 未決事項

- Skill評価のベンチマーク設計（LearningBenchとの分担）。
- クライアントがロード時の失効再確認をサポートしない場合の補償措置（エクスポートTTL等）。
- Skill自動生成（P1）のコンパイラ詳細。
