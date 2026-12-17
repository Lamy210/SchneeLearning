# SchneeLearning 製品要件（PRD）

| 項目 | 値 |
| --- | --- |
| Status | Accepted（確定方針に基づく起草、レビュー対象） |
| Version | 0.1 |
| Date | 2026-12-17 |
| Related | `docs/vision.md`, `docs/specifications/*`, `docs/evaluation/*`, `docs/roadmap.md` |

要件IDの接頭辞: `PR-`（製品要件）。詳細仕様側のID（`LEARN-`, `SRCH-`, `SKILL-` など）と相互参照する。

## 1. 目的と背景

コーディングエージェントは強力だが、経験を跨セッションで活かせず、同じ指摘・同じ失敗を繰り返す。既存のメモリー製品は「保存と想起」に強く、「検証・承認・失効・評価」に弱い。SchneeLearningは、経験を候補化し、リスクに応じて承認し、検索・適用し、効果を測って改善する学習基盤を提供する。

背景の詳細: `docs/research/competitive-analysis.md`、`docs/vision.md`。

## 2. ターゲットと利用シナリオ

| ID | シナリオ | 主アクター |
| --- | --- | --- |
| PR-UX-001 | 開発者がClaude Codeで「テストはモックを使わず実DBで」と指摘する。次回以降、同種の候補がPreference/Lessonとして適用される。 | 個人開発者 |
| PR-UX-002 | OpenCodeで作業を終え、Claude Codeへ引き継ぐ。未完了タスク、決定事項、利用Skillバージョンが引き継がれる。 | 個人開発者 |
| PR-UX-003 | チームが承認済みLessonをGitでレビューし、PRで共有する。誤ったLessonはsupersedeされる。 | チーム |
| PR-UX-004 | 管理者が組織スコープのConstraintを配布し、リポジトリ外への漏洩を防ぐ。 | 管理者 |
| PR-UX-005 | 日本語のレビューコメントから、英語のエラーコードを含む知識を検索する。 | 開発者 |
| PR-UX-006 | 外部Skill（SKILL.md + script）を取り込み、レビュー・検疫・承認してから有効化する。 | チーム |
| PR-UX-007 | CIが使えない環境で、ローカル検証証跡をコミットSHAに紐づけて残す。 | 開発者 |

## 3. 製品スコープ

### 3.1 P0（基盤・基本機能）

- 経験収集とイベントストア（SQLite）
- 学習候補生成（Episode化、指摘・失敗分析、分類、重複排除、リスク評価、承認ルーティング）
- Git管理の知識ストアと承認・失効
- 日英バイリンガル検索（完全一致・FTS5/BM25・trigram・Feature Hashing・RRF融合）
- Skillレジストリ・検索・ガバナンス（基本）
- セッション収集・検索・スナップショット引き継ぎ
- Claude Code / OpenCode 連携（フック、プラグイン、MCP、Skill）
- 品質フィードバック収集（Biome/tsc/Vitest/CI/レビュー）
- RecallBench縮小版
- 開発基盤（Biome、Lefthook、型検査、テスト、アーキテクチャ検査、ローカル検証）

### 3.2 P1（学習・検索の高度化）

- 多言語Embedding（Transformers.js + multilingual-e5-small）
- Skillコンパイラ、バイリンガルSkill生成、Skill評価・進化
- LearningBench
- クライアント間学習共有
- 経験インポーター（過去セッション、Git履歴、PR、レビュー）
- 組織同期

### 3.3 P2（発展）

- 適応検索、学習型品質ルール、学習分析・品質学習分析、Webダッシュボード
- 外部Skillレジストリ
- Codex、Paperclip連携

## 4. 機能要件

### 4.1 学習（SchneeLearn）

| ID | 要件 | 優先 |
| --- | --- | --- |
| PR-LRN-001 | プロンプト、指摘、応答、ツール結果、差分、コミット、PR、レビュー、診断、テスト、ビルド、設計判断、セッション終了、サブエージェント結果、過去セッションを取り込める SHALL。 | P0 |
| PR-LRN-002 | 収集と学習処理を分離し、フック内で重い処理をせず永続ジョブキューへ登録する SHALL。 | P0 |
| PR-LRN-003 | 全イベントでLLMを呼ばず、軽量な候補生成・重複排除・重要度判定・バッチ処理を行う SHALL。 | P0 |
| PR-LRN-004 | 学習パイプラインの19段階を定義し、各段階を再実行可能・冪等にする SHALL。 | P0 |
| PR-LRN-005 | 学習成果を Fact/Lesson/Preference/Decision/Procedure/Skill/Negative Knowledge/Constraint/Hypothesis/Regression Test Candidate/Quality Rule Candidate に分類する SHALL。 | P0 |
| PR-LRN-006 | 一時的な要求と永続的な方針を区別し、明示的訂正を適用範囲・有効期限・根拠付きで保存する SHALL。 | P0 |
| PR-LRN-007 | 矛盾する指摘は時系列・適用範囲・権限・明示的上書きで解決し、解決不能なら人間または独立レビューへ回す SHALL。 | P0 |
| PR-LRN-008 | 作業完了・テスト成功のみを学習の正しさの根拠にしない SHALL。事実・推測・仮説を区別して記録する。 | P0 |
| PR-LRN-009 | 候補の処理結果として作成・更新・統合・保留・却下・関連付けを記録する SHALL。 | P0 |
| PR-LRN-010 | 利用後の効果測定に基づき改善・失効・置換できる SHALL。 | P1 |

### 4.2 検索（SchneeRecall）

| ID | 要件 | 優先 |
| --- | --- | --- |
| PR-SRC-001 | 知識、経験、Skill、設計判断、過去セッション、Gitコミット、PR・レビュー、エラー履歴、テスト結果、コード情報を検索できる SHALL。 | P0 |
| PR-SRC-002 | 完全一致、エラーコード、ルールID、ファイルパス、識別子、FTS5/BM25、Unicodeトークン化、日本語分割、文字N-gram、Feature Hashing、同義語辞書、多言語Embedding、RRF、再ランキング、MMR、メタデータ・スコープ・権限フィルタを組み合わせる SHALL。P0ではEmbeddingなしで基本検索が動作する。 | P0 |
| PR-SRC-003 | 完全一致・全文・ベクトルのスコアを無条件に直接加算しない SHALL。 | P0 |
| PR-SRC-004 | 日本語↔日本語、英語↔英語、日本語↔英語、英語↔日本語、日英混在、技術略語、CamelCase、snake_case、エラーコード、Unicode正規化を扱う SHALL。 | P0 |
| PR-SRC-005 | コード、識別子、パス、診断IDは原文を保持し、自然言語向け正規化で破壊しない SHALL。 | P0 |
| PR-SRC-006 | 無効化知識、失効Skill、権限外スコープを検索結果やLLMコンテキストへ混入させない SHALL。 | P0 |
| PR-SRC-007 | トークン予算管理、無関連結果の拒否、検索根拠の提示、Skillルーティング、利用状況記録を行う SHALL。 | P0 |
| PR-SRC-008 | 翻訳は原文を置換せず、出所・信頼度付きの派生データとして扱う SHALL。 | P0 |

### 4.3 Skill（SchneeSkill）

| ID | 要件 | 優先 |
| --- | --- | --- |
| PR-SKL-001 | Agent Skills標準と互換に読み書きし、独自メタデータを標準形式と混同しない SHALL。 | P0 |
| PR-SKL-002 | 自動生成、既存取込、外部OSS登録、検索、適用・非適用条件、依存、バージョン、重複・矛盾検出、品質評価、独立レビュー、人間承認、更新、統合、無効化、取消、ロールバック、利用履歴、効果測定を管理する SHALL。 | P0/P1 |
| PR-SKL-003 | 各Skillの生成根拠、経験、関連コミット、適用範囲、前提条件、実行権限、リスク、検証条件、履歴を管理する SHALL。 | P0 |
| PR-SKL-004 | 未承認候補をClaude Code/OpenCodeが自動ロードする場所へ直接出力しない SHALL。 | P0 |
| PR-SKL-005 | 外部Skillのスクリプト、動的コマンド、外部通信、権限要求を信頼済みとして扱わない SHALL。 | P0 |
| PR-SKL-006 | 正式な状態遷移表と不変条件を持ち、不正遷移・同時更新・承認競合・失効後の再読込を防ぐ SHALL。 | P0 |

### 4.4 セッション（SchneeSession）

| ID | 要件 | 優先 |
| --- | --- | --- |
| PR-SES-001 | 現在セッションの収集、過去セッションの取込、検索、作業履歴・状態・未完了タスク・決定事項・利用Skillバージョン・関連コミット・Worktree・テスト/レビュー状況・エラーを管理する SHALL。 | P0 |
| PR-SES-002 | コンテキスト圧縮前後の引き継ぎ、チェックポイント、クライアント間（Claude Code↔OpenCode）の引き継ぎを共通スナップショットで支援する SHALL。 | P0 |
| PR-SES-003 | クライアント内部状態の完全復元を前提としない SHALL。 | P0 |
| PR-SES-004 | 履歴取込時の権限、同意、機密情報、保存期間を定義・強制する SHALL。 | P0 |

### 4.5 クライアント連携（SchneeConnect）

| ID | 要件 | 優先 |
| --- | --- | --- |
| PR-CLT-001 | Claude CodeとOpenCodeをP0から同等に設計対象とし、クライアント固有アダプターと共通学習コアを分離する SHALL。 | P0 |
| PR-CLT-002 | ClientAdapter、EventCollector、SessionAdapter、SkillAdapter、ContextProvider、FeedbackProvider、CapabilityDiscovery、ModelProvider の共通契約を定義する SHALL。 | P0 |
| PR-CLT-003 | 公式API・Plugin・Hook・MCP・Skill・セッション形式を調査し、対応範囲と制約を明記する SHALL。 | P0 |
| PR-CLT-004 | クライアントの認証情報を無断取得・転用せず、既存契約の規約に従う SHALL。 | P0 |
| PR-CLT-005 | 対応バージョン、未対応機能、互換性マトリクス、統合テスト方法を定義する SHALL。 | P0 |

### 4.6 品質（SchneeQuality）

| ID | 要件 | 優先 |
| --- | --- | --- |
| PR-QLT-001 | Biome、Lefthook、TypeScript、Vitest、CI、レビューの診断を共通形式へ正規化して学習エンジンへ取り込む SHALL。 | P0 |
| PR-QLT-002 | 診断元、ルールID、エラーコード、重要度、関連ファイル、原因、修正差分、再検証結果、関連コミット、発生回数、再発状況を保持する SHALL。 | P0 |
| PR-QLT-003 | 単純なフォーマット違反を無条件にSkill化せず、再利用性・重要度・再発防止効果で分類する SHALL。 | P0 |
| PR-QLT-004 | 学習エンジンが既存フックやLint設定を無断変更できない承認境界を持つ SHALL。 | P0 |

### 4.7 ガバナンス（SchneeGovernance）

| ID | 要件 | 優先 |
| --- | --- | --- |
| PR-GOV-001 | リスクに応じた自動承認・独立レビュー・人間承認のポリシーを適用する SHALL。 | P0 |
| PR-GOV-002 | 承認記録を追記専用・改ざん検出可能に保つ SHALL。 | P0 |
| PR-GOV-003 | 承認とツール実行権限の付与を分離する SHALL。 | P0 |
| PR-GOV-004 | 個人・組織・リポジトリ・コンポーネントの階層スコープと権限を強制する SHALL。 | P0 |
| PR-GOV-005 | 知識の失効・取消・ロールバックを監査可能に行う SHALL。 | P0 |

### 4.8 ストレージ・同期

| ID | 要件 | 優先 |
| --- | --- | --- |
| PR-STR-001 | Gitを承認済み知識・Skill・ポリシー・履歴の正本、SQLiteをローカルイベント・候補・セッション・キュー・インデックス・評価・利用履歴・キャッシュの保存先とする SHALL。 | P0 |
| PR-STR-002 | GitとSQLiteの不整合、部分失敗、重複処理、並列書込、障害復旧を扱う SHALL。 | P0 |
| PR-STR-003 | Git履歴を生セッションログや認証情報の保存先にしない SHALL。 | P0 |
| PR-STR-004 | WALファイルを複数端末間で同期しない SHALL。 | P0 |
| PR-STR-005 | 再構築可能なインデックスと失ってはいけないデータを区別し、バックアップ・復元・移行・スキーマ版管理・再構築手順を提供する SHALL。 | P0 |

### 4.9 評価

| ID | 要件 | 優先 |
| --- | --- | --- |
| PR-EVL-001 | RecallBench（検索評価）とLearningBench（学習評価）を独立して設計・実行できる SHALL。 | P0/P1 |
| PR-EVL-002 | 評価データの調整用と最終テスト用を分離し、過適合を防ぐ SHALL。 | P0 |
| PR-EVL-003 | 評価端末・OS・CPU・RAM・ストレージ・モデル・データセット・設定を記録する SHALL。 | P0 |
| PR-EVL-004 | アクセス権限違反と失効済み知識の混入を重大な不合格条件として扱う SHALL。 | P0 |

### 4.10 CLI・OSS提供

| ID | 要件 | 優先 |
| --- | --- | --- |
| PR-OSS-001 | npmでCLIを配布し、設定なしでも安全に使える最小構成を提供する SHALL。 | P0 |
| PR-OSS-002 | Claude Code / OpenCode向けPlugin、MCP Server、Agent Skillsエクスポート、SDK、設定ファイル、バージョン管理、マイグレーション、Doctor、インストール/アンインストールを提供する SHALL。 | P0/P1 |
| PR-OSS-003 | 日英README、日英ドキュメント、CONTRIBUTING、SECURITY、ライセンス、リリースプロセス、拡張ガイドを整備する SHALL。 | P0 |

## 5. 非機能要件

詳細とSLOは `docs/evaluation/performance-evaluation.md`。

| ID | 要件（暫定目標、実測で確定） |
| --- | --- |
| PR-NFR-001 | 検索 p95 200ms以内（10,000件、参照ハードウェア、ウォームインデックス）を暫定目標とする。 |
| PR-NFR-002 | 最低10並列セッションを安全に扱えること。 |
| PR-NFR-003 | 100,000件規模の知識保存を初期設計目標とする。 |
| PR-NFR-004 | 外部LLMの利用上限・障害時も、経験収集・既存知識検索・作業継続が可能であること。 |
| PR-NFR-005 | プロンプトフックの追加遅延 p95 100ms以内、ハードタイムアウト2秒（暫定）。 |
| PR-NFR-006 | コミット済みローカルイベントのRPO 0、インデックス再構築のRTO 10分以内（暫定）。 |
| PR-NFR-007 | オフラインでP0の全機能（外部LLMによる拡張を除く）が動作すること。 |
| PR-NFR-008 | データ整合性、冪等性、再実行可能性、監査可能性、観測可能性を備えること。 |

## 6. 非スコープ

- モデルの事前学習・ファインチューニングの提供
- クラウドSaaSの運用（任意の同期先は除く）
- IDE・ターミナルの全面置換
- 特定ベンダーへの最適化専用設計
- 未承認の外部Skillの自動実行
- Git履歴や共有済み複製からの完全削除の保証（不可能であることを明記）

## 7. 受入条件（P0）

1. `schnee init` 後、設定なしでローカルイベント収集と検索が動作する。
2. Claude CodeとOpenCodeの両方で、プロンプト→イベント→候補→承認→検索→Skill管理の一連の流れが統合テストで確認できる。
3. 日英8分類の縮小RecallBenchが実行でき、権限違反・失効混入の指標が0件である。
4. `openspec validate --all --strict` が成功する。
5. Biome、型検査、Vitest、アーキテクチャ検査、機密情報検査がローカルで実行でき、コミットSHAに紐づく証跡を生成できる。
6. Critical/Highの未解決セキュリティ・権限・誤学習問題がない。
7. 承認済み知識はGitに、ローカル状態はSQLiteに保存され、SQLite再構築後も承認状態が失われない。

## 8. 成功指標

| 指標 | 目標（P0） | 測定 |
| --- | --- | --- |
| 指摘再発率 | ベースライン比で低下 | LearningBench / セッション指標 |
| 検索 Hit@5 | 縮小RecallBenchで基準値以上 | RecallBench |
| 権限外取得率 | 0% | RecallBench セキュリティケース |
| 失効知識取得率 | 0% | RecallBench |
| 検索 p95 | 200ms以内（10k、暫定） | Performance Evaluation |
| 誤学習率 | 人間レビューサンプルで許容閾値以下 | LearningBench |
| フック遅延 | p95 100ms以内 | 統合計測 |
| セットアップ時間 | 5分以内（`npm i` 後から初回検索まで） | 手動計測 |

数値は**暫定目標**であり、実測なしに達成済みとは扱わない。

## 9. 依存関係・リスク

| リスク | 影響 | 対策 |
| --- | --- | --- |
| クライアントAPIの変更 | 連携破損 | アダプター分離、CapabilityDiscovery、互換性マトリクス、統合テスト |
| SQLiteドライバーの差異 | 動作差 | ドライバーポート、共通適合テスト |
| Embeddingモデルのサイズ・速度 | 検索遅延 | P1導入、EmbeddingなしでP0成立、評価で判断 |
| LLMコスト | 運用負荷 | デフォルト無効、予算上限、バッチ、キャッシュ |
| 誤学習 | 信頼低下 | 候補と承認の分離、根拠必須、独立レビュー、失効 |
| GitとSQLiteの不整合 | データ損失/誤表示 | Gitを正本、起動時照合、再構築可能性 |
| 日本語トークナイズ | 検索品質 | Intl.Segmenter + trigram + N-gramの多段構成、RecallBenchで評価 |

## 10. リリース段階とExit Criteria

`docs/roadmap.md` に詳細。要約:

- **P0**: 基本ループと両クライアント連携。日英検索、Skill基本管理、品質ゲート。
- **P1**: Embedding、Skill進化、LearningBench、クライアント間・組織間共有。
- **P2**: 適応検索、学習型品質ルール、分析、外部Skillレジストリ、追加連携。

P0だけで利用価値が成立すること（学習→検索→適用の基本ループ）をExit条件に含める。

## 11. トレーサビリティ

要件IDと仕様・ADR・OpenSpec Change・評価の対応は `docs/traceability.md` で管理する。
