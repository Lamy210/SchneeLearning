# 設計レビュー記録

| 項目 | 値 |
| --- | --- |
| Date | 2026-12-17（初回）, 2026-12-18（再レビュー） |
| 対象 | 本リポジトリの仕様一式（docs/ 全57ファイル、openspec/changes/ 全26 Change、ADR 30件） |
| 方法 | 独立サブエージェント4体による領域別レビュー + 本エージェントの機械的自己検査 |
| 変更 | レビュー担当はファイルを変更していない。修正は本エージェントが行った。 |

## 1. レビューの範囲と分担

| レビュー | 担当領域 | 主な観点 |
| --- | --- | --- |
| RV-1 | アーキテクチャ/データ整合性 | 矛盾、欠落、循環、並列競合、Git/SQLite、承認競合、セキュリティ境界 |
| RV-2 | 検索/評価 | スコア融合、日本語処理、認可、指標、過適合、性能 |
| RV-3 | 学習/Skill | パイプライン、冪等性、一般化、誤学習、状態遷移、承認分離 |
| RV-4 | クライアント/OSS/プロセス | 対称性、認証情報、プライバシー、ライセンス、ロードマップ、トレーサビリティ |

重大度: **Critical**（権限昇格・秘密漏洩・承認偽装・任意実行・失効再利用）、**High**（重大な仕様矛盾・実装不能・検証不能）、**Medium**（限定影響・曖昧さ）、**Low**（軽微な不整合）、**Nit**（表記）。

## 2. 総括

| 重大度 | 件数 | 未解決 |
| --- | --- | --- |
| Critical | 0 | 0 |
| High | 17 | 0（すべて修正済み。初回15 + 再レビュー2） |
| Medium | 42 | 1（性能参照機の未確定。意図的な未決事項として記録） |
| Low | 12 | 0 |
| Nit | 1 | 0 |

- 設計上の重大な未解決矛盾はない。ただし、性能SLOの正式値は参照ハードウェア確定まで**暫定**である。
- 再レビュー（第5節）で新たなCritical/Highが報告された場合、この結論は無効とする。

## 3. 指摘と対応

### 3.1 RV-1 アーキテクチャ/データ整合性

| # | 重大度 | 指摘 | 対応 |
| --- | --- | --- | --- |
| 1 | High | 承認チェーン追記の排他・分岐解決がない | `data-contracts.md` §9、`GOV-002`、`skill-lifecycle.md` §5.3に、スコープ別チェーンの排他制御・分岐検出時は自動修復せず人間レビュー、を追加。 |
| 2 | High | 承認チェーンの真正性が任意署名に依存 | 鍵なしハッシュの限界を明記し、署名付き記録/コミットまたは外部アンカーを要求。`SEC-INV-016`・T-14・`GOV-002`を更新。 |
| 3 | Medium | D3検出時に「保存しない」と「除去して保存」が矛盾 | 値を除去してイベント保存、全フィールドD3なら破棄、に統一（`security-boundaries.md`、`learning-engine.md` 段階3）。 |
| 4 | Medium | 知識の `Quarantined` 状態がスキーマにない | `KnowledgeStatus` に `quarantined` を追加し、検索除外・復帰は新承認と定義。 |
| 5 | Medium | 既定ローカルのスナップショットがGit管理パスに書かれる | 既定は SQLite、`.schnee/sessions/` は `--share` 時のみ、に修正（`data-flow.md`、`session-handoff.md`、`SESS-051`）。 |
| 6 | Medium | チェックポイント冪等キーの `sequence` が契約にない | `SessionSnapshot` に `trigger`/`sequence` を追加し、`sessionId:trigger:sequence` を冪等キーと定義（`SESS-021`）。 |
| 7 | Medium | 失効記録がバージョン非束縛で順序未定義 | `RevocationRecord` に `version?`/`chainPosition` を追加し、失効は作成済み全版に及び、以後の新版は失効参照の新承認を要すると定義。 |
| 8 | Medium | 「セッションスコープ」が `ScopeLevel` にない | `ScopeRef` に `session`（`sessionId`+`expiresAt`、永続化・一般化不可）を追加（ADR-0022更新）。 |
| 9 | Medium | `ScopeRef` のレベル別必須項目が未検証 | 判別共用体とZod検証で必須項目を強制。欠落は拒否。 |
| 10 | Medium | Skillの `name` とディレクトリ名一致が正本配置と矛盾 | 一致要件はエクスポート時レイアウトのみに適用。正本は `sk_<ULID>`（`SKILL-002`、`SKL-001`）。 |
| 11 | Medium | `Active` のみロードと `Deprecated` の猶予期間が矛盾 | 猶予は既エクスポート分のTTL管理のみ。再ロードは禁止（T17）。概要図の `Rejected` も正式表に一致させた。 |
| 12 | Low | コンポーネント図の矢印が循環・層逆転 | 呼び出し/データ供給の一方向と明記し、逆流は破線へ。`Ho` 重複を `SN` に統合。 |
| 13 | Low | 段階14-16の冪等キーが仕様と不一致 | 14-15は候補ID+content hash、16はknowledge_id+versionに分割。 |
| 14 | Low | `event_key` の構成要素が未定義 | `hash(source.client, externalId ?? (type+occurredAt+contentHash))` と定義。 |
| 15 | Low | `QG-` IDが文書とChangeで別意味 | Change側を `QG-101`〜`QG-109` へ改名。名前空間規約を `traceability.md` §0に追加。 |

### 3.2 RV-2 検索/評価

| # | 重大度 | 指摘 | 対応 |
| --- | --- | --- | --- |
| 1 | High | no-answer判定がRRF絶対スコアに依存 | アーム別のスケール不変な証拠と一致種別で判定し、RRFスコアを使わない（`SRCH-038`、§6.4）。 |
| 2 | High | 語彙一致必須によりdense限定の意味一致を打ち消す | dense有効時はdense類似度も一致証拠として数える。 |
| 3 | High | MMRでRRFスコアとコサインを同一式に加減算 | MMR前にrelevanceを[0,1]へmin-max正規化し、λはdevで校正。 |
| 4 | High | dev/test分割がケース単位でクラスタ分離がない | 出所文書・テンプレート・言い換えクラスタ単位で分割し、近似重複を検査。devは調整用/検証用に分割。 |
| 5 | Medium | ケースに実行者（principal）がない | `principal` と付与スコープを追加し、認可期待値はACL参照実装（評価対象とは別）から導出。 |
| 6 | Medium | 集計方法・no-answer除外・予算適用前後が未定義 | macro平均、no-answer除外、ランキングは予算前、予算は別指標、と明記。 |
| 7 | Medium | 合格基準のベースラインが未定義 | ベースラインをB2（BM25）とし、信頼区間下限>0とカテゴリ別非劣化を条件に追加。 |
| 8 | Medium | 同一devセットの多重利用 | devを調整用/検証用に分割し履歴を記録。ADAPTゲートへの効果量・CI要求は未強化（残存事項）。 |
| 9 | Medium | Feature Hashing のIDFと差分索引が不整合 | IDFを `indexVersion` に固定して保存し、再構築時のみ再計算。 |
| 10 | Medium | P0のFeatureベクトル保存先がない | `doc_features(id, vector, dims, idf_version, contentHash)` を設計に追加。 |
| 11 | Medium | 混在テキストの区間言語が未定義 | `TextRecord.spans` を追加し、区間ごとに分割規則を適用。 |
| 12 | Medium | p95目標に参照ハードウェアがない | 未決であることを明記し、確定までは「未検証の暫定値」かつ相対比較を併用（残存事項）。 |
| 13 | Medium | `SRCH-*` / `RB-*` のID再利用 | 検索Change側を `RET-*`、評価Change側を `RB-1xx` へ改名。 |
| 14 | Medium | 無効知識は質性指標任せ | `Invalid Knowledge Retrieval Rate`（superseded/expired/quarantined）を追加し、0以外は不合格。 |
| 15 | Low | denseのチャンク集約が未定義 | 文書スコアは最大チャンクコサインを既定とし、代替は評価時のみ（`DENSE-002`）。 |

### 3.3 RV-3 学習/Skill

| # | 重大度 | 指摘 | 対応 |
| --- | --- | --- | --- |
| 1 | High | `LEARN-*` のIDが文書とChangeで別意味 | Change側を `LEARN-070`〜`LEARN-090` へ改名（重複なしを確認）。名前空間規約を追加。 |
| 2 | High | 段階版変更後の「現在の出力」が不定で候補が重複 | チェックポイントに採用 `stageVersion` を記録し、下流は採用版のみ。旧版は `comparisonOnly`。 |
| 3 | High | 承認が本文ハッシュのみに束縛され、スコープ・権限・リスク変更で再承認されない | 承認をガバナンス射影（contentHash + scope + capabilities + risk + appliesWhen）に束縛（`SKILL-INV-02`、`approvalHash`）。 |
| 4 | High | Active Skillの更新・進化を表す遷移がない | バージョン単位の不変レコード＋`lineageId` を定義し、原子的置換（INV-13）を追加。 |
| 5 | High | Deprecatedから失効できない | `Deprecated → Revoked/Quarantined`（T23/T24）を追加し、失効優先を明記。 |
| 6 | High | 一時制約がConstraintのR2既定と矛盾 | `session` スコープのephemeral制約（R0自動承認・自動失効・一般化不可）として分離。 |
| 7 | Medium | 置換順序と同名Active禁止が循環 | 原子的置換とINV-11の同一lineage例外で解消。 |
| 8 | Medium | 矛盾解決の優先順位が内部矛盾し、信頼度がない | 失効事前適用を含む単一順序（明示上書き→時系列→スコープ→権限→信頼度→保留）へ統合し、プライバシー設定を別軸と明記。 |
| 9 | Medium | 品質診断の閾値が分類単位 | fingerprint（または検証済み共通原因）単位に変更し、既定を「5回以上かつ3セッション以上」と明記。 |
| 10 | Medium | 品質設定の保護対象が文書間で不一致 | `SEC-INV-016` を正本リストとし、各文書は参照のみ。CI・scripts・`.lefthook/`・policiesを追加。 |
| 11 | Medium | 段階14-19の担当Changeと処理結果の対応がない | §4.1.1の対応表を追加。`held` は段階11で確定し下流をスキップ。 |
| 12 | Medium | R2でレビュー担当と承認者が同一でよい | INV-05を拡張し、R2では分離。単一ユーザー例外は理由を記録。 |
| 13 | Medium | LearningBenchが評価モデルのみ固定 | `evaluationModel` と `generationModel` を分離して両方を固定/記録。 |
| 14 | Medium | 条件表の意味が未定義でGが複合 | 条件の操作定義を明記し、GをG1（日英検索）とG2（+共有）に分割。 |
| 15 | Medium | R0自動承認の独立検証がない | R0を狭い知識種別に限定し、独立の決定的再検証＋サンプリング人間監査を要求（`LEARN-090`）。 |

### 3.4 RV-4 クライアント/OSS/プロセス

| # | 重大度 | 指摘 | 対応 |
| --- | --- | --- | --- |
| 1 | High | `CLNT-*` IDが親仕様とChangeで衝突 | Change側を `CLNT-UC/CC/OC/CX/PC-*` へ改名。 |
| 2 | High | `SESS-031` を別意味で再定義 | セッション検索を `SESS-060` に改名し、`SESS-031` は同意のまま。 |
| 3 | High | 取込要件の所有Changeが矛盾 | トレーサビリティで、P0のクライアントセッション取込（session-handoff）とP1の経験インポーター（IMP）を分割。 |
| 4 | Medium | MCP SDKのライセンス記載が不一致 | 「npmメタデータはMIT、GitHubはNOASSERTION、LICENSEは実装時に確認」へ統一。 |
| 5 | Medium | 「認証情報」の範囲が曖昧 | クライアント所有（禁止）とユーザー提供の連携資格情報（接続層のみ、保存・ログ禁止）に分類。 |
| 6 | Medium | `opencode.db` の直接読取可否が曖昧 | 取込は公式エクスポートのみ、DBは変更しないと明記。 |
| 7 | Medium | `contentHash` の検出力を過大表現 | 「偶発的な破損の検出」に限定し、真正性は署名付きマニフェストで別途。 |
| 8 | Medium | C01の非目標とタスク（verify/doctor）が矛盾 | 「製品ドメイン機能は含まないが検証CLI・Doctor・パッケージ骨格は含む」に修正。 |
| 9 | Medium | npm配布・install/uninstallの所有Changeがない | C01にパッケージングタスクと `QG-109`（パッケージ・可逆インストール・Doctor）を追加。 |
| 10 | Medium | 共有と同期で競合解決順序が不統一 | 正準リゾルバーを定義し、`SHR-004`/`SHR-013` を統一。 |
| 11 | Medium | ロードマップ図と表の依存が不一致 | 表を正本とし、クライアント統合の依存に P0-06/P0-08 を追加。 |
| 12 | Low | クライアント間のイベント非対称 | 共通最小イベント集合と未知イベントの統一ポリシーを追加（`CLNT-009`/`CLNT-010`、idleをStop相当に）。 |
| 13 | Low | ダッシュボードの外部バインド・CSRF | 非ループバックを常に拒否し、CSRF対策を要件化（`AN-002`）。 |
| 14 | Low | レジストリのハッシュが同一index由来 | ハッシュは完全性であり真正性ではないと明記し、ユーザー確認済みハッシュ/署名済みカタログを要求。 |
| 15 | Nit | `**WHEN」` の誤記 | 修正し、全Changeで記法を統一。 |

## 4. 自己検査で発見した問題

| 重大度 | 問題 | 対応 |
| --- | --- | --- |
| High | `client-adapters` capability内でクライアント別Changeの要件名が重複（アーカイブ時に衝突） | Claude Code / OpenCode / Codex ごとに要件名を一意化。 |
| Medium | 各レビュー後の再検査で、OpenSpecの日本語シナリオ記法に、THENマーカーと全角括弧が混ざった誤記が325箇所 | 一括修正し、0件を確認。 |
| Medium | 評価仕様のトレーサビリティ行が、親仕様の `LEARN-050〜053`（効果測定）をEpisode学習へ誤対応 | LearningBench/Skill進化へ修正。 |

## 5. 再レビュー

### 5.1 決定的検証（本エージェント）

| 検証 | 結果 |
| --- | --- |
| `openspec validate --all --strict` | 26 passed, 0 failed |
| ADR参照の実在 | 全参照が実在 |
| Change名の実在 | 全参照が実在 |
| Mermaidフェンス | 全ファイル均衡 |
| capability内の要件名重複 | 0 |
| 日本語シナリオ記法の誤記 | 0 |
| `node tools/spec/check-specs.mjs` | 0 findings（144ファイル） |
| `node tools/spec/check-ids.mjs` | 0 findings（594 ID。206は H-07 以前の検出数） |

### 5.2 独立サブエージェント再レビュー

修正後の再レビューを独立エージェントに依頼し、2026-12-18 に結果を受領した。

**結果**: Critical 0。新規 High 2、Medium 6、Low 4。すべて修正済み。

| # | 重大度 | 指摘 | 対応 |
| --- | --- | --- | --- |
| 1 | High | `LB-*` が learningbench.md とChangeで同一ID・別意味。traceability §0 が `LB` をChange固有としていた | Change側を `LB-1xx` へ改名。§0で `LB`/`QFL`/`RB` を規範IDと明記 |
| 2 | High | `QFL-*` が quality-feedback-learning.md とChangeで同一ID・別意味。閾値の意味も不一致 | Change側を `QFL-1xx` へ改名し、閾値を fingerprint単位の「5回以上かつ3セッション以上」に統一 |
| 3 | Medium | G1/G2分割後も「7条件」と `--conditions ...G` が残存 | 8条件（A〜G2）へ統一（文書・OpenSpec・CLI・AC） |
| 4 | Medium | RecallBench例の `scope` に `orgId` が欠落 | ケース/コーパス例を修正 |
| 5 | Medium | `Invalid Knowledge Retrieval Rate` が合格基準・失敗条件・RB-AC-03に未反映 | 追加して整合 |
| 6 | Medium | `requires/conflictsWith` がバージョン単位IDを参照し、置換で依存が壊れる | lineageId へ解決し Active 版を参照、循環も lineage 単位 |
| 7 | Medium | 引き継ぎの冪等キーに `trigger` が欠落 | `sessionId:trigger:sequence` へ修正 |
| 8 | Medium | `ScopeLevel` に `session` が未反映 | 追加 |
| 9 | Low | `SRCH-033` が存在しない `revokedAt` を参照 | `RevocationRecord` 不在条件へ修正 |
| 10 | Low | `authorized` の測り方が曖昧 | 参照期待値とエンジンACL判定の役割を明確化 |
| 11 | Low | MMRのsimilarityが[0,1]に写像されていない | `(1+cos)/2` と明記 |
| 12 | Low | traceabilityのID範囲が実在と不一致 | 規範IDとChange-local IDを分けて修正 |

**問題なしと確認された主要観点**: ID名前空間（クライアント・学習・検索・QG帯）、Skillのバージョン/承認/失効モデル、no-answerとdense、IDF固定、RecallBenchの集計・分割・ベースライン、ScopeRefとクエリ拒否、アーキテクチャ図の層構造。

新規Highは2件とも修正し、その後の機械検証（仕様リンタ、ID検査、OpenSpec strict）で0 findingsを確認した。意味内容の再々レビューは人間の最終確認に委ねる。

## 6. 残存事項（受容または延期）

| ID | 内容 | 状態 | 理由 |
| --- | --- | --- | --- |
| OPEN-01 | 参照ハードウェアの最低ラインと正式SLO | 未決 | 実測が必要。確定まで全性能値を暫定扱い。 |
| OPEN-02 | 要件IDの個別行へのトレーサビリティ展開 | 延期 | 現在はファミリー単位。実装時に詳細化。 |
| OPEN-03 | 適応検索ゲートの効果量・信頼区間要求の強化 | 延期 | RecallBench実測後に校正。 |
| OPEN-04 | 承認記録の署名方式（Git署名/Sigstore/外部アンカー） | 未決 | 実装時に選択。検出限界は文書化済み。 |
| OPEN-05 | サンドボックス実装（OS別） | 未決 | 実装フェーズ。 |
| OPEN-06 | 各クライアントのセッション履歴取込の公式手段 | 未確認 | 実装時に公式仕様を確認。 |

## 7. 設計完了の判定

- Critical: 0。
- High: 17件（初回15 + 再レビュー2）すべて修正済み。再レビュー後の新規Critical/Highは0。
- 機械検証: 仕様リンタ・ID検査・OpenSpec strict がいずれも0 findings。
- 本記録は「仕様の正式版」ではなく、レビュー可能な設計提案である。ADRの `Proposed` 項目と `OPEN-*` は実装・実測で確定する。
- **PR #1 追加レビュー（2026-12-18）により再び Request Changes 相当の指摘があったため、本判定は第8節の検証完了まで保留する。**


## 8. PR #1 追加レビュー（2026-12-18）

PR #1 に対して追加の設計・仕様レビューを受領した（Request Changes 推奨）。Critical 3、High 10 と、学習・検索・承認・ロードマップ・OpenSpec への改善提案を含む。

### 8.1 指摘と対応

| ID | 指摘 | 対応 | 状態 |
| --- | --- | --- | --- |
| C-01 | Git巻き戻しで失効済みSkillが復活 | `GovernanceWatermark` を追加し、チェーン後退時は影響対象を隔離（fail closed）。`SEC-INV-017`、`GOV-010`、data-flow/recovery を更新 | 修正済み |
| C-02 | 承認ハッシュの束縛が契約と不一致 | `ApprovalManifest`（全ファイルのMerkle root + scope/capabilities/risk/適用条件/依存/サンドボックス）と `manifestDigest` を導入。`ApprovalRecord.subject` に必須化。署名対象・信頼鍵・鍵失効を明記 | 修正済み |
| C-03 | Skill失効をクライアントで保証できない | 管理型MCPロードを既定、ネイティブSkillsエクスポートを互換モードに分離。実行直前再検証。非強制クライアントへの危険Skill自動エクスポート禁止 | 修正済み |
| H-01 | 認証済み実行主体の共通契約がない | `Principal` / `Role` / `ScopeGrant` を定義し、全入口での認可を要求（`CLNT-011`, `CLNT-UC-008`） | 修正済み |
| H-02 | 複数ファイルGit更新が非原子的 | 単一パス限定コミットまたは完了マニフェストを必須化（`GOV-012`） | 修正済み |
| H-03 | WorktreeごとのDBが承認ロックを分離 | 共通GitディレクトリのロックまたはGit ref CASを必須化（`QG-042`, `GOV-012`） | 修正済み |
| H-04 | 旧ワーカーがリース失効後に書き込める | `leaseFencingToken` を導入し、完了時に一致を要求（`DATA-018`） | 修正済み |
| H-05 | イベント冪等キーの定義が文書間で異なる | `data-contracts.md` §5 に正準定義を置き、`LEARN-012` と data-flow は参照のみに変更 | 修正済み |
| H-06 | R0自動承認の対象が曖昧 | 許可条件・禁止条件を明文化（`learning-engine.md` §7.1、`LEARN-090`） | 修正済み |
| H-07 | 仕様リンタが表のIDを検出しない | 正本系文書の表の先頭セルを定義として解析。検出数 206→594、0 findings | 修正済み |
| H-08 | D2の共有条件が不統一 | D0-D3 × 保存/Git/同期/LLM/エクスポートの正本マトリクスを定義（`security-boundaries.md` §3.1） | 修正済み |
| H-09 | イベント保存とジョブ登録の一貫性 | 同一SQLiteトランザクション（Outbox）を必須化（`DATA-017`） | 修正済み |
| H-10 | 検証証跡が改ざん可能 | 対象の完全識別子（tree hash、差分ダイジェスト、コマンド定義ハッシュ）と `verify --check` を追加（`QG-035`〜`037`） | 修正済み |

### 8.2 改善提案の採否

| 提案 | 判断 | 反映先 |
| --- | --- | --- |
| 学習候補の差分更新（既存Skillの改善を優先） | 採用 | `LEARN-038`, `LEARN-094` |
| 反証・失敗の原因分類 | 採用 | `LEARN-037`, `LEARN-093` |
| 根拠の独立性・自己循環防止 | 採用 | `LEARN-035`, `LEARN-036`, `LEARN-091`, `LEARN-092` |
| 知識の陳腐化検知 / Shadow評価 / 影響分析 | P1で採用 | `implement-skill-evolution` の将来拡張（本PRでは未追加） |
| クエリ種別ルーティング | 採用 | `search-engine.md` §5.2 |
| RecallBenchのCI判定の誤り（上側→下側） | 修正 | `recallbench.md` §4.1.2 |
| 検索以外の評価項目（不要注入率、トークン削減） | 採用 | RecallBench指標 |
| 承認の再利用・冪等性・状態管理 | 採用 | `SKILL-050`〜`055`, `SKL-013` |
| P0の再編（P0-A/B/C、LearningBench最小版のP0化） | 採用 | `roadmap.md`（P0 15 / P1 5 / P2 6） |
| モデル・プロバイダー・トークン・レイテンシの学習記録 | 採用 | `ModelUsage`（候補・承認） |
| Paperclip決裁連携のP1前倒し | 保留 | `P2-26`（必要時に前倒し） |
| モデル利用・予算管理の独立Change | 不採用（既存で充足） | ADR-0029, 学習基盤 |
| Markdown ASTによる完全なリンタ | 将来 | 現在は表の先頭セル方式。限界を `tools/spec/README.md` に記載 |

### 8.3 マージ前チェックリストへの回答

| # | 項目 | 仕様段階の状態 |
| --- | --- | --- |
| 1 | 承認・失効のGit巻き戻し対策 | 仕様化済み（C-01） |
| 2 | 承認対象の正準マニフェスト | 仕様化済み（C-02） |
| 3 | 認証主体と権限の共通契約 | 仕様化済み（H-01） |
| 4 | Worktree横断の排他・原子性 | 仕様化済み（H-02/H-03） |
| 5 | Skill失効のクライアント別強制方式 | 仕様化済み（C-03。実クライアントでの強制力は実装時に検証） |
| 6 | イベント冪等キーとジョブ再実行 | 仕様化済み（H-04/H-05/H-09） |
| 7 | 仕様リンタの検査対象拡張 | 実装済み（H-07） |
| 8 | P0の最小学習ループと評価条件 | ロードマップ再編済み |
| 9 | 修正後の独立した意味内容レビュー | 完了（2026-12-18）。11項目は解消、H-05/H-10は部分解消→修正済み、新規Critical/High 0 |
| 10 | 最新HEADへのOpenSpec・仕様検証 | 実行済み（OpenSpec 26/26、ID 594件・文書144件で0 findings） |

独立検証の結果、残り11項目（C-01〜C-03、H-01〜H-04、H-06〜H-09）は解消を確認。H-05（data-flow の独自 event_key 定義）と H-10（`VerificationAttestation` の識別子フィールドと `--check` タスク）は部分解消と判定されたため、正準定義への参照化、`subject`（tree hash・差分ダイジェスト・設定ハッシュ）と署名フィールドの追加、`--check` タスクの追記を行った。

### 8.4 未解決・実装段階へ持ち越す項目

- 実クライアントに対する失効強制の実証（管理型MCPの実装が必要）。
- 署名鍵の運用（信頼鍵の配布・失効）。
- 仕様リンタのAST化（現在は表の先頭セルのみ）。
- SLOの実測、Embeddingの品質、Shadow評価などのP1項目。


## 9. 追加サブエージェントレビュー（2026-12-18、PR #1 修正後）

PR #1 の追加レビュー対応後に、独立レビューを3領域で再実行した（ガバナンス/セキュリティ、学習/Skill/検索、文書/プロセス整合性）。

### 9.1 文書・プロセス整合性レビュー（完了）

結果: Medium 5、Low 6、Nit 1。Critical/High なし。全件修正済み。

| 重大度 | 指摘 | 対応 |
| --- | --- | --- |
| Medium | トレーサビリティに新規ID（LEARN-035〜038, SRCH-013, SKILL-050〜055, SKILL-INV-13, SEC-INV-017/018, DATA-017/018, QG-080〜084, QG-110〜113）が未反映 | ファミリー範囲を実IDへ更新 |
| Medium | `PR-UX-001〜007` が未追跡 | PR-UX行を追加 |
| Medium | P0-B の P0-13/14 が P0-C の P0-10 に依存しウェーブ順と矛盾 | P0-10 を P0-B へ移動 |
| Medium | `requirements.json` の `$schema` 参照先が存在しない | `docs/requirements.schema.md` を作成 |
| Medium | `LB-1`/`QFL-1` の予約がなくChange-local IDを検査できない | `reservedChangePrefixes` に追加 |
| Low | P1表が空行で分断 | 修正 |
| Low | P番号とC番号の対応が不明 | 対応表を traceability §4 に追加 |
| Low | レビュー記録のID検出数が206のまま | 594へ更新（206はH-07以前） |
| Low | MCP SDKライセンスの記載が文書間で不一致 | npm MIT / GitHub NOASSERTION / LICENSE要確認に統一 |
| Low | traceabilityのDATA/QG行が重複 | 統合 |
| Low | `integrate-*` が実在しないChange名 | 実名を列挙 |
| Nit | 「后」「。。」 | 修正 |

### 9.2 ガバナンス/セキュリティレビュー（完了）

結果: Critical 1、High 5、Medium 6。全件修正済み。

| 重大度 | 指摘 | 対応 |
| --- | --- | --- |
| Critical | Principal の確立・認証が未定義（承認偽装） | data-contracts §2 に認証規則（人間=OSセッション、エージェント=署名付き委任）、grant ⊆ org、委任時部分集合、有効期限の交差、session一致、`sg_`永続化と失効対象化を追加。`CLNT-UC-008` にシナリオ追加 |
| High | 生成者 principal がレコードにない | KnowledgeRecord / LearningCandidate / SkillRecord に `generatedBy`、ApprovalRecord の approver に `principalId`/`role`/`requestedRole` を追加 |
| High | 水位の保存先・祖先検証・不在時の扱いが不明 | push済みアンカーへのミラー、同位置ハッシュ不一致の検出、水位不在+承認ありは隔離、失効記録への署名を追加 |
| High | 承認の有効期限・世代がない | `expiresAt`、`approvalEpoch`、`GOV-013`、`SKL-013` を追加。検疫解除は新世代の承認を要求 |
| High | 失効の版範囲と再承認参照がない | `RevocationRecord.subject.version/contentHash`、`ApprovalManifest.revocationRefs`、版別パスを定義 |
| High | artifactDigest が policy/grant 未定義。分類・grant権限・policy rules が対象外 | subjectType 別の定義と governance 項目を追加 |
| Medium | ハッシュ計算の循環（signature が hash 対象） | `sha256(domain || canonical(record without hash and signature))` に修正 |
| Medium | scopeKey がレコードになく、レイアウトがスコープ別でない | `scopeKey` を追加し `.schnee/governance/<scopeKey>/` に分離 |
| Medium | Fencing token が副作用書込に適用されない | `(jobId, fencingToken)` を全ジョブ由来書込で検証（`DATA-018`） |
| Medium | 信頼度がクライアント申告 | コアが再導出し申告値を無視（`LEARN-070`） |
| Medium | スナップショットに scope/classification がない | `SESS-170` で追加 |
| Medium | 制御プレーン一覧に設定・クライアント設定がない | `SEC-INV-016` と ADR-0030 に追加 |

### 9.3 学習/Skill/検索レビュー（完了）

結果: High 2、Medium 10。Criticalなし。全件修正済み。

| 重大度 | 指摘 | 対応 |
| --- | --- | --- |
| High | 既定リスク表と §7.1 が矛盾（hypothesis R0、repo fact R0、org decision R1） | hypothesis は R1（検証済みのみ R0）、fact は component かつ決定的根拠のみ R0、org の decision/procedure は R2 へ整合 |
| High | exact を RRFアーム（重み1.5）とタイブレーク専用で二重定義 | exact を優先候補保証+タイブレーク専用に確定し、重み表から削除（search-engine §6.1、ADR-0020、design） |
| Medium | `spans` の offset 基準が不明 | `original` の UTF-16 コード単位と明記し、正規化写像を保持 |
| Medium | Feature Hashing のバケットが8bitのみ | `readUInt32LE(0) % dims` と `digest[4]&1` の符号に固定 |
| Medium | 共有コーパスの `authorized` が複数 principal で不定 | ケース側 `expected.unauthorizedDocIds` へ移し参照ACLで導出 |
| Medium | No-answer Accuracy が2成分で基準が単一 | balanced accuracy を正式指標とし、感度・特異度・FPRを別掲・別閾値 |
| Medium | 片側CIの向きが誤り | 劣化は「上側CI<0」、改善は「下側CI>0」 |
| Medium | レイテンシ測定回数が不一致（100 vs 30） | 正式100回、スモーク30回と役割を明記 |
| Medium | LearningBench の提案/タスクが A〜G のまま | A〜G2（8条件）へ更新 |
| Medium | 検索ベンチの提案/タスクに無効知識指標がない | `Invalid Knowledge Retrieval Rate` を追加 |
| Medium | INV-02（version 束縛）と SKILL-050（version なしキー）が矛盾 | 承認は manifestDigest に束縛し、version は記録、同一 digest は再利用と統一 |
| Medium | 段階18の担当が P1 表記で、LearningBench を運用データの生成元と誤認 | P0 に修正し、`EffectivenessReport` の所有者を implement-feedback-learning に明記 |

### 9.4 現時点の判定

- 第9節の3レビューで新規に報告された Critical 1、High 7、Medium 16 はすべて修正済み（Low/Nit は §9.1）。
- 最終の独立検証（8項目）: 5項目は即時「解消」、3項目（承認epoch、リスク表、exactアーム）は「部分解消」→ 修正済み。最終状態で未解決の Critical/High は 0。
- 実装段階で検証すべき項目（管理型MCPによる失効強制、署名鍵運用、実クライアントのセッション手段）は `OPEN-*` として残る。
- これ以降の新規指摘は、PRレビューまたは実装フェーズで扱い、本記録を更新する。


## 10. PR #1 再々レビュー（2026-12-18、HEAD 0c461b1）

結果: Request Changes。Critical 2、High 6、Medium 3、Low 1、仕様リンタの対象漏れ。

### 10.1 指摘と対応

| ID | 重大度 | 指摘 | 対応 | 状態 |
| --- | --- | --- | --- | --- |
| C-01 | Critical | OSユーザーIDでは人間とAIを区別できない | `ApprovalBroker` と `HumanApprovalProof`（manifestDigest・nonce・expiresAt・principalId への署名、エージェント環境から鍵不可達）を定義。OS UIDはローカル操作者の識別のみ。非対話CLIは承認扱いしない。R2は証明必須で、ブローカー不在時はActive不可（`CLNT-011`, `CLNT-UC-008`, T-11） | 修正済み |
| C-02 | Critical | 状態変更ごとの epoch 増加で承認直後に無効化 | `approvalEpoch` は検疫・失効・承認対象の変更でのみ増加し、通常のActive化では増やさないと明記（`GOV-013`, `SKILL-050`, `SKL-013`） | 修正済み |
| H-01 | High | Worktree横断ロックだけではチェーン分岐を防げない | 正本ref `refs/schnee/governance/<scopeKey>` へのCAS追記を正本とし、作業ツリーはミラーと定義（`GOV-012`） | 修正済み |
| H-02 | High | 古いGit+古いSQLite+アンカー不可で水位を確認できない | 信頼レベル（anchored/local-verified/unverified）を定義。読取・収集・検索は常時可、実行可能Skillのエクスポート・新規承認の有効化・組織同期は local-verified 以上。unverifiedかつ承認ありは隔離（`GOV-010`） | 修正済み |
| H-03 | High | マニフェスト対象の不足・ハッシュの意味が未整理 | `statement` を knowledge の artifactDigest に追加、`version` を manifestDigest の対象外、classification の写し関係、contentHash/artifactDigest/manifestDigest の意味の正本、T12 を manifestDigest へ | 修正済み |
| H-04 | High | ScopeGrant の付与先・委任・失効が未定義 | `granteePrincipalId`、`parentGrantId`、`inheritedActions`、連鎖失効、権限変更の再承認を追加。Principal の申告 grant をそのまま信頼しない | 修正済み |
| H-05 | High | イベント冪等キーがセッション間で衝突しうる | クライアント種別・`clientInstanceId`・セッション・外部ID・種別を含む正準定義へ更新。同一キー異内容は競合として保存 | 修正済み |
| H-06 | High | P0のLearningBenchがP1機能に依存 | `learningbench-mini`（A〜E、P0）と `learningbench-full`（A〜G2、P1）に分離（`LB-102`, ロードマップP0-15） | 修正済み |
| M-01 | Medium | `generatedBy` の二重定義 | 重複を削除 | 修正済み |
| M-02 | Medium | 未知の列挙値を一律に読み飛ばす | risk/capabilities/status/decision など安全性に関わる未知値は fail closed（`DATA-AC-03`） | 修正済み |
| M-03 | Medium | 署名なし証跡のマージ利用条件が不明確 | CI不可時のみ、PR添付＋レビュー担当のSHA/dirty/内容確認を条件に利用可。CI可能時はCI必須（`QG-038`） | 修正済み |
| L-01 | Low | PR本文の数値が古い | 本ラウンドの修正後にPR本文を更新する | 対応予定 |
| L-02 | Low | 仕様リンタが `docs/architecture/` を対象外 | `isCanonical` に architecture を追加。検出 597→613 ID、0 findings | 修正済み |

### 10.2 前回指摘の再評価

レビューは C-01、C-02、H-01〜H-05、H-07、H-10 を「部分解消」と評価した。その原因（ブローカー不在、epoch増加、正本ref、水位の信頼、マニフェスト意味論、grantee、冪等キー、architecture未検査）は本節で修正した。C-03、H-04、H-08、H-09 は「設計改善済み/解消」と評価された。

### 10.3 判定

- 新規の Critical/High は修正済み。独立検証を実行中であり、その結果で未解消がなければ仕様段階の Critical/High は 0 とする。
- 実装段階の未決事項は `OPEN-01`〜`OPEN-06` のまま。


## 11. 追加レビュー（2026-12-18、PR #1 HEAD 0c461b1 + 未コミット修正）

PR #1の再々レビュー対応後、4つの独立レビューを追加実行した。Criticalは0。

### 11.1 データ契約の型監査（High 4 / Medium 8）

- `ApprovalManifest.version` の二重定義を解消。
- 列挙リテラル（snake_case）と表示名（Active等）の正準規約 `DATA-019` を追加。
- `SkillRecord.classification`、`PolicyRecord`/`ScopeGrant` のガバナンス項目を追加。
- ブローカー入力に `approvalId` を追加し署名対象と一致。
- `sg_`/`hap_` をID表へ登録し、`approvalHash` を削除（`approvalRef` + `manifestDigest` に一本化）。
- 外部レビュー本文をT3に統一。
- チェックポイント/idle/permission が学習イベント種別でないことを明記。
- 未定義だった `durability`、`sourceGroup`、`mergedFrom`、`SearchDocumentKind`、`EffectivenessReport` を追加。
- `SkillRecord` の `changes`/`validation.lastRunAt`/`translations` を整合。
- `SKILL-050` のepoch増加条件を統一。

### 11.2 充足監査（元の策定指示との照合、Medium 1 / Low 4）

- 英語のみだった要件ブロック24件と ADR-0028 を日本語へ統一。
- `docs/oss-strategy.md`（OSS提供戦略）を新規作成し、PRD/ロードマップから参照。
- 調査文書に「適用可能性は推論」であることを明記し、AutoSkillのSHA（`94c47ca`）を記録。
- トレーサビリティの個別ID展開は `OPEN-02` として継続（ファミリー単位のまま）。
- 最終レビューの記録は本節で完了。

### 11.3 実装可能性（Critical 0 / High 4 / Medium 8）

契約を維持しつつ、P0での実施範囲を明示して解消した。

- `learningbench-mini` を A〜C に限定（D以降はP1機能）。
- P0を v0.1（P0a）/v0.2（P0b）に分割し、ウェーブはテーマ分類で実行はトポロジカル順と明記。
- `schnee init` の所有を `establish-project-foundation` に追加。
- MCPサーバーの所有を `implement-bilingual-search`（`RET-013`）に追加。
- 履歴取込はP0の取込サービスを再利用し、P1インポーターは Git/PR/レビューと未対応形式に限定。
- Principal発行と承認ブローカーを `implement-git-memory-store`（`GOV-015`）に追加。
- ガバナンス・テスト・検索校正・実行可能Skill失効強制は、契約を保ちつつP0/P1の段階を明記。
- `data-contracts` のTSブロックを型検査するタスクを追加。
- 不採用: ブローカーのP1送り（承認偽装のCriticalに反する）、水位の削除（巻き戻し対策を失う）。

### 11.4 再検証（部分解消3件 + フェンス破損）

- H-01: `SQLite排他` の許容を削除し、正本refへのCASを必須化。
- H-04: 実効期限に親grantの期限を含め、scope-grant の artifactDigest に grantee/parent を束縛。
- H-05: イベント種別を常に冪等キーへ含め、全参照文書を統一。
- data-contracts §2 のコードフェンス破損を構造ごと修正。
- 最終状態: `openspec validate --all --strict` 26/26、仕様リンタ0 findings（148文書）、ID検査0 findings（616 ID）。

### 11.5 判定

- 追加レビューで報告された Critical/High はすべて修正済み。
- 最後の差分（H-01/04/05とフェンス）は、独立エージェントではなく、grep・リンタ・OpenSpec検証・型監査の再確認で検証した。
- 残る未決は実装・実測フェーズの `OPEN-*`（SLO、署名鍵運用、サンドボックス、実クライアントでの失効強制、Embedding品質、Shadow評価）。
