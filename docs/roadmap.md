# 開発ロードマップ

| 項目 | 値 |
| --- | --- |
| Status | Proposed |
| Version | 0.1 |
| Date | 2026-12-17 |
| Related | `docs/product-requirements.md`, `docs/roadmap.md` 内のChange一覧, `openspec/changes/` |

## 1. 原則

- RM-001: P0だけで利用価値が成立する（学習→検索→適用の基本ループ）。
- RM-002: P1・P2を待たなければ基本機能が使えない設計にしない。
- RM-003: 各Changeは独立してレビュー・検証・ロールバックできる。
- RM-004: 依存関係を満たさないChangeを先行して実装しない。
- RM-005: 評価（RecallBench / LearningBench）を通過しない高度化をリリースしない。
- RM-006: セキュリティの Critical/High 未解決事項がある限り、正式リリースしない。
- RM-007: 日程ではなくExit Criteriaで段階を判定する（見積りは実測後）。

## 2. フェーズ概要

```mermaid
flowchart LR
    subgraph P0[P0 基盤・基本機能]
        A[基盤・品質ゲート] --> B[学習基盤]
        B --> C[ローカル保存]
        C --> D[学習パイプライン]
        D --> E[日英検索]
        E --> F[Skill管理]
        F --> G[セッション引き継ぎ]
        G --> H[品質フィードバック]
        H --> I[RecallBench]
        I --> J[Claude Code / OpenCode連携]
        I --> N[LearningBench 最小版]
        J --> N
    end
    subgraph P1[P1 学習・検索の高度化]
        J --> K[多言語Embedding]
        J --> L[経験インポーター]
        F --> M[Skill進化]
        J --> O[クライアント間共有]
        O --> P[組織同期]
    end
    subgraph P2[P2 発展]
        K --> Q[適応検索]
        H --> R[学習型品質ルール]
        N --> S[分析・ダッシュボード]
        F --> T[外部Skillレジストリ]
        J --> U[Codex]
        J --> V[Paperclip]
    end
```

## 3. P0: 基盤・基本機能

### 3.1 目的

両クライアントで、経験収集→候補→承認→検索→Skill管理→セッション引き継ぎの基本ループを実証する。日英検索と品質ゲートを含む。

### 3.2 P0ウェーブ

| ウェーブ | 目的 | 対象 |
| --- | --- | --- |
| P0-A 安全な基盤 | 保存・承認・契約・品質の土台 | P0-01, P0-02, P0-03, P0-04, P0-05 |
| P0-B 最小の自律学習ループ | 収集→候補→承認→検索→引き継ぎ→適用 | P0-06, P0-07, P0-08, P0-09, P0-10, P0-13, P0-14 |
| P0-C 品質評価と初期リリース | 品質・評価・配布 | P0-11, P0-12, P0-15 |

### 3.3 Change一覧

| # | Change | 主な内容 | 依存 |
| --- | --- | --- | --- |
| P0-01 | `establish-project-foundation` | TypeScript strict、Biome、Lefthook、Vitest、ローカル検証、Worktree安全、依存境界 | - |
| P0-02 | `establish-learning-foundation` | イベント分類、19段階パイプライン契約、知識種別、訂正・矛盾、プライバシー取込 | P0-01 |
| P0-03 | `establish-universal-client-contract` | ClientAdapter等の共通契約、CapabilityDiscovery、縮退 | P0-01 |
| P0-04 | `implement-local-event-store` | SQLiteイベントログ、永続ジョブキュー、マイグレーション、保持 | P0-02 |
| P0-05 | `implement-git-memory-store` | Git正本レコード、承認/失効チェーン、同期・照合、バックアップ | P0-02, P0-04 |
| P0-06 | `implement-episode-learning` | Episode化、原因分析、候補抽出、一般化、矛盾、リスク、承認ルーティング | P0-05 |
| P0-07 | `implement-feedback-learning` | 指摘・訂正の分類、一時/永続、スコープ昇格制限、上書き解決 | P0-06 |
| P0-08 | `implement-bilingual-search` | 原文保持、分割、FTS5/BM25/trigram、Feature Hashing、辞書、Query Planner、RRF、予算・権限 | P0-05 |
| P0-09 | `implement-skill-management` | Agent Skills互換、レジストリ、状態機械、承認束縛、検疫、エクスポート制限 | P0-05 |
| P0-10 | `implement-session-handoff` | スナップショット、チェックポイント、取込同意、クライアント間引き継ぎ | P0-04, P0-05 |
| P0-11 | `implement-quality-feedback-collection` | 診断正規化、分類、再発集約、品質設定の承認境界 | P0-06 |
| P0-12 | `implement-retrieval-benchmark` | RecallBenchハーネス、8分類、指標、P0-mini、比較条件 | P0-08 |
| P0-13 | `integrate-claude-code` | Hookマッピング、Plugin、Skillsエクスポート、MCP | P0-03, P0-06, P0-08, P0-09, P0-10 |
| P0-14 | `integrate-opencode` | Pluginフック、イベント、Skills、MCP | P0-03, P0-06, P0-08, P0-09, P0-10 |
| P0-15 | `implement-learning-benchmark` | LearningBench最小版（条件A〜C、誤学習、統計）。full（A〜G2）はP1で拡張 | P0-06, P0-12 |

### 3.4 Exit Criteria（P0）

1. `schnee init` 後、設定なしでイベント収集と検索が動く。
2. Claude Code と OpenCode の両方で基本ループの統合テストが通る。
3. RecallBench P0-mini が実行でき、権限外取得・失効混入が0。
4. 日英8分類の縮小セットで基本検索が動作（Embeddingなし）。
5. 未承認Skillがクライアントの自動ロードパスに存在しない。
6. `openspec validate --all --strict` 成功、ローカル検証証跡を生成できる。
7. セキュリティ評価で Critical 0、High は修正または承認済み受容。
8. 独立レビューで Critical/High の未解決仕様矛盾がない。
9. LearningBench 最小版が実行でき、誤学習率が報告される。

### 3.5 リリース分割と段階導入

P0は1回のリリースにせず、途中の価値を出せる2段階に分ける（ウェーブはテーマ分類であり、実行順は依存のトポロジカル順とする）。

| マイルストーン | 範囲 | 版 |
| --- | --- | --- |
| v0.1（P0a） | P0-A + P0-B のうち1クライアント、学習/検索/Skill基本ループ、RecallBench smoke | 0.1.0 |
| v0.2（P0b） | 2クライアント目、セッション引き継ぎ、LearningBench mini、配布・Doctor | 0.2.0 |

複雑な機構は契約を維持しつつ、P0での実施範囲を限定する。

- **ガバナンス**: セキュリティ不変条件（HumanApprovalProofの署名検証、approvalEpochによる失効判定、マニフェスト束縛、ローカル巻き戻し検出と fail-closed 隔離、ブローカーの対話確認）はP0で必須。P1へ送るのは実装・運用の高度化のみ（リモートアンカー、組織間の鍵管理、署名の完全運用、承認再利用の最適化、組織スコープgrant）。
- **テスト**: P0は不変条件のプロパティテスト、Skillライフサイクルとジョブキューのモデルテスト、アダプター/ドライバー適合テスト。ファジングとミューテーションはP1。
- **検索**: P0は初期固定重みで smoke（権限・失効・完全一致・決定性を主指標）。重み・閾値・MMR λの校正と合格基準は800件のP1。
- **Skill失効**: P0は管理型MCPロード。ネイティブエクスポートは非実行Skillのみ。実行可能Skillのクライアント別強制はP1で実証する。

## 4. P1: 学習・検索の高度化

### 4.1 目的

Skillの自動生成・評価・進化、多言語Embedding、複数エージェント間の学習共有を強化する。

### 4.2 Change一覧

| # | Change | 主な内容 | 依存 |
| --- | --- | --- | --- |
| P1-15 | `implement-multilingual-embeddings` | e5-small、Transformers.js、ベクトル保存・無効化、正確スキャン、フォールバック | P0-08, P0-12 |
| P1-16 | `implement-experience-importer` | 過去セッション、Git履歴、PR、レビューの取込と同意・匿名化 | P0-10, P0-02 |
| P1-17 | `implement-skill-evolution` | Skillコンパイラ、バイリンガル生成、評価、更新・統合、ロールバック | P0-09, P0-12 |
| P1-18 | `implement-cross-client-sharing` | クライアント間の知識共有、帰属、競合解決 | P0-13, P0-14 |
| P1-19 | `implement-organization-sync` | 組織スコープ同期、認可、暗号化、競合 | P1-18 |

### 4.3 Exit Criteria（P1）

- RecallBenchでEmbeddingありの日英横断がベースライン比で改善し、コストが許容範囲。
- Skill進化の前後比較で改善率が有意、誤学習が閾値以下。
- LearningBenchで承認あり（E）が生成のみ（D）より誤学習で優位。
- Claude Codeで学習した知識がOpenCodeで適用される。
- 組織同期でスコープ外漏洩が0。

## 5. P2: 発展

| # | Change | 主な内容 | 依存 |
| --- | --- | --- | --- |
| P2-21 | `implement-adaptive-retrieval` | クエリ適応のアーム選択・重み・再ランキング（評価ゲート付き） | P0-08, P1-15 |
| P2-22 | `implement-learned-quality-rules` | 学習型品質ルール候補、人間承認、段階導入 | P0-11, P0-15 |
| P2-23 | `implement-analytics-dashboard` | 学習・品質分析、Webダッシュボード（Hono、ローカル） | P0-12, P0-15 |
| P2-24 | `implement-external-skill-registry` | 外部Skillレジストリ、来歴、検疫、ピン留め | P0-09 |
| P2-25 | `integrate-codex` | Codexアダプター（Plugin/Hook/AGENTS.md/ Skills） | P0-03 |
| P2-26 | `integrate-paperclip` | Paperclip連携（MCP/制御プレーン） | P0-03 |

Exit Criteria（P2）: 適応検索がRecallBenchで固定設定を上回り、後退がない。学習型ルールが全て人間承認を経る。ダッシュボードが機密を漏らさない。追加クライアントが共通契約に適合する。

## 6. リリース条件

| リリース | 条件 |
| --- | --- |
| v0.1.0 (P0) | P0 Exit Criteria、ドキュメント（日英）、SECURITY、CONTRIBUTING、npm配布、Doctor |
| v0.2.0 (P1) | P1 Exit Criteria、マイグレーション、後方互換 |
| v0.3.0 (P2) | P2 Exit Criteria、拡張ガイド、レジストリ |

- RM-010: 破壊的変更はメジャー/マイナーとマイグレーションガイドで管理する。
- RM-011: リリース前に RecallBench/LearningBench のsmokeとセキュリティ評価を実行する。

## 7. リスクと対応

| リスク | 影響 | 対応 |
| --- | --- | --- |
| クライアントAPI変更 | 連携破損 | アダプター分離、互換マトリクス、縮退 |
| Embeddingの日本語品質不足 | 検索目標未達 | RecallBenchで比較、モデル差し替え可能に |
| 誤学習 | 信頼低下 | 承認分離、LearningBench、失効 |
| スコープ漏洩 | 重大 | 検索時認可、セキュリティ評価 |
| 過剰設計 | 開発停滞 | モジュラーモノリス、1パッケージ、Change分割 |
| SQLite性能 | スケール限界 | 計測、インデックス、必要時ベクトル分離 |

## 8. 未決事項

- 参照ハードウェアとSLOの正式確定。
- P1のEmbeddingモデル最終選定。
- 外部Skillレジストリの運営主体（セルフホスト前提）。
- 各クライアントの将来バージョン追随ポリシー。
