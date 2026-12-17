# ADR 索引

| 項目 | 値 |
| --- | --- |
| Date | 2026-12-17 |
| Convention | 1決定1ファイル。連番。`Status` は Accepted / Proposed / Superseded / Rejected。 |
| Related | `openspec/changes/`, `docs/traceability.md` |

## 状態の凡例

| Status | 意味 |
| --- | --- |
| **Accepted** | 承認済みの確定方針に基づく決定。 |
| Proposed | 提案。レビュー・実測・評価を経て確定する。 |
| Superseded | 後続ADRに置き換えられた（本文は残す）。 |
| Rejected | 採用しない。 |

## 一覧

| ADR | タイトル | Status |
| --- | --- | --- |
| [ADR-0001](0001-typescript-as-primary-language.md) | TypeScriptを主要開発言語として採用する | **Accepted** |
| [ADR-0002](0002-node-and-bun-responsibilities.md) | Node.jsとBunの責務を分離する | Proposed |
| [ADR-0003](0003-modular-monolith.md) | モジュラーモノリスを採用する | Proposed |
| [ADR-0004](0004-git-and-sqlite-responsibilities.md) | GitとSQLiteの責務を分離する | Proposed（方針は確定） |
| [ADR-0005](0005-sqlite-driver.md) | SQLiteドライバーをポート化し `node:sqlite` を既定とする | Proposed |
| [ADR-0006](0006-local-first.md) | Local Firstを採用する | **Accepted** |
| [ADR-0007](0007-event-driven-learning.md) | 学習をイベント駆動型パイプラインで行う | Proposed |
| [ADR-0008](0008-persistent-job-queue.md) | 永続ジョブキューをSQLite上に実装する | Proposed |
| [ADR-0009](0009-common-client-contract.md) | Claude CodeとOpenCodeの共通クライアント契約を定義する | Proposed（方針は確定） |
| [ADR-0010](0010-mcp-adoption.md) | MCPをクライアント連携の共通インターフェースとして採用する | Proposed |
| [ADR-0011](0011-agent-skills-compatibility.md) | Agent Skills標準と互換に読み書きし、独自メタデータを分離する | Proposed |
| [ADR-0012](0012-skill-generation.md) | Skillは経験から生成し、検証と承認を経て進化させる | Proposed（方針は確定） |
| [ADR-0013](0013-risk-based-approval.md) | リスクベースで承認をルーティングする | Proposed（方針は確定） |
| [ADR-0014](0014-knowledge-versioning.md) | 知識を不変レコード+バージョンで管理する | Proposed |
| [ADR-0015](0015-revocation-and-rollback.md) | 知識の失効・取消・ロールバックは状態遷移で行う | Proposed |
| [ADR-0016](0016-bilingual-search.md) | 日本語・英語検索は原文保持+多段トークナイズ+trigramで行う | Proposed（方針は確定） |
| [ADR-0017](0017-bm25-feature-hashing-embedding.md) | BM25・Feature Hashing・Embeddingを目的別に組み合わせる | Proposed |
| [ADR-0018](0018-vector-search.md) | ベクトル検索は正確スキャンから始め、必要時にsqlite-vecを使う | Proposed |
| [ADR-0019](0019-multilingual-embedding-model.md) | 多言語Embeddingはmultilingual-e5-smallを初期候補とする | Proposed |
| [ADR-0020](0020-ranking-fusion.md) | 検索ランキングはRRFで統合し、生スコアを加算しない | Proposed |
| [ADR-0021](0021-evaluation-separation.md) | 検索評価と学習評価を分離する | Proposed |
| [ADR-0022](0022-scope-hierarchy.md) | 知識は個人・組織・リポジトリ・コンポーネントの階層で管理する | Proposed（方針は確定） |
| [ADR-0023](0023-secret-handling.md) | 機密情報は保存前に除去し、外部送信は既定拒否とする | Proposed |
| [ADR-0024](0024-session-handoff.md) | セッション引き継ぎは共通スナップショットで行う | Proposed |
| [ADR-0025](0025-biome-lefthook.md) | BiomeとLefthookを初期開発基盤から採用する | **Accepted** |
| [ADR-0026](0026-ci-independent-quality.md) | CIに依存せずローカル検証で品質を担保する | **Accepted** |
| [ADR-0027](0027-external-oss-policy.md) | 外部OSSは依存・参考・評価対象を分離して扱う | **Accepted** |
| [ADR-0028](0028-local-sync-and-backup.md) | ローカル同期とバックアップはGitとSQLiteバックアップAPIで行う | Proposed |
| [ADR-0029](0029-llm-usage-and-cost.md) | LLM利用は任意・予算制で行い、samplingに依存しない | Proposed |
| [ADR-0030](0030-self-improvement-boundary.md) | 自己改善の安全境界を定める | Proposed |

## 確定済み方針（Accepted）と提案の区別

Accepted は、仕様策定指示の「確定済み設計方針」に対応するもの、または本ADRで方針が承認済みと言えるもの。Proposed はレビュー・実測が必要な技術判断である。Proposed のADRを根拠に「確定した」と主張しない。
