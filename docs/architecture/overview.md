# アーキテクチャ概要

| 項目 | 値 |
| --- | --- |
| Status | Proposed（確定方針: モジュラーモノリス候補） |
| Date | 2026-12-17 |
| Related | ADR-0003, ADR-0004, ADR-0009, ADR-0010 |

本ドキュメントはシステムコンテキスト、論理コンポーネント、モジュール依存関係を示す。パイプライン図は `docs/architecture/pipelines.md`、データフローと保存は `docs/architecture/data-flow.md`、セッション引き継ぎは `docs/architecture/session-handoff.md`、セキュリティ境界は `docs/architecture/security-boundaries.md`、復旧は `docs/architecture/recovery.md` を参照。

## 1. システムコンテキスト図

SchneeLearningは、開発者のマシン上で動くローカルプロセス群と、Gitリポジトリ、SQLiteデータベース、任意の外部LLM・同期先から構成される。

```mermaid
flowchart LR
    Dev[開発者]
    subgraph Clients[エージェントクライアント]
        CC[Claude Code]
        OC[OpenCode]
        Other[将来: Codex / Paperclip]
    end
    subgraph SL[SchneeLearning]
        CLI[schnee CLI]
        Plugin[クライアントPlugin / Hook]
        MCP[MCP Server]
        Core[学習コア + 検索 + ガバナンス]
    end
    Git[(Git リポジトリ)]
    DB[(SQLite ローカルDB)]
    LLM[外部LLM API / MCP Sampling<br/>任意・デフォルト無効]
    Org[組織同期先<br/>P1・任意]

    Dev --> Clients
    Clients --> Plugin
    Clients --> MCP
    Dev --> CLI
    Plugin --> Core
    MCP --> Core
    CLI --> Core
    Core --> Git
    Core --> DB
    Core -. 任意 .-> LLM
    Core -. 任意 .-> Org
```

**信頼境界の要点**: クライアント、外部LLM、同期先、Gitに取り込まれる外部コンテンツは、すべてコアに対して信頼できない入力である。詳細は `docs/specifications/security-model.md`。

## 2. 論理モジュールと物理パッケージ

論理モジュールは責務の境界であり、初期段階では**単一npmパッケージ内のディレクトリ**として実装する（モジュラーモノリス）。マイクロサービス化やパッケージ分割は行わない。

| 論理モジュール | 責務 | 初期の物理配置 | 主要データ |
| --- | --- | --- | --- |
| SchneeLearn | 学習エンジン。イベント→Episode→候補→分析→一般化→リスク→承認ルーティング | `src/learning/` | 候補、Episode、パイプライン状態 |
| SchneeRecall | 検索エンジン。クエリ解析→候補生成→融合→再ランキング→予算管理 | `src/retrieval/` | 検索インデックス、検索プラン、利用記録 |
| SchneeMemory | 知識管理。Git正本レコード、SQLiteローカル状態、スキーマ、同期 | `src/memory/` | KnowledgeRecord、イベント、ジョブ、監査 |
| SchneeSkill | Skill管理・生成・進化。Agent Skills互換、ライフサイクル | `src/skill/` | SkillRecord、SKILL.md、履歴 |
| SchneeSession | セッション管理。収集、取込、検索、チェックポイント、引き継ぎ | `src/session/` | SessionSnapshot、セッション索引 |
| SchneeQuality | 品質検査・指摘学習。診断正規化、再発分析 | `src/quality/` | DiagnosticEnvelope、再発統計 |
| SchneeConnect | クライアント・外部連携。アダプター、MCP、Plugin、LLMプロバイダー | `src/connect/` | ケイパビリティ記述、アダプター設定 |
| SchneeGovernance | 承認・監査・権限管理。スコープ、リスク、承認記録、失効 | `src/governance/` | ApprovalRecord、RevocationRecord、権限 |
| 共通基盤 | 型、Zodスキーマ、ID、エラー、設定、ログ | `src/shared/` | 設定、型定義 |

CLIは `src/cli/` に置き、上記モジュールを呼び出すだけのアダプターとする。

## 3. コンポーネント図

```mermaid
flowchart TB
    subgraph Connect[SchneeConnect]
        CCA[ClaudeCodeAdapter]
        OCA[OpenCodeAdapter]
        MCPS[MCP Server]
        SKA[SkillAdapter]
        CTX[ContextProvider]
        FB[FeedbackProvider]
        CD[CapabilityDiscovery]
        MP[ModelProvider]
    end
    subgraph Core[共通学習コア]
        subgraph Learn[SchneeLearn]
            EC[EventCollector]
            EP[EpisodeBuilder]
            CA[CandidateExtractor]
            RCA[CauseAnalyzer]
            GEN[Generalizer]
            CDE[ContradictionDetector]
            RISK[RiskAssessor]
            VAL[Validator]
        end
        subgraph Recall[SchneeRecall]
            QP[QueryPlanner]
            CG[CandidateGenerators]
            FUSE[RankFusion - RRF]
            RR[Reranker / MMR]
            PACK[ContextPacker]
        end
        subgraph Skill[SchneeSkill]
            REG[SkillRegistry]
            LCM[LifecycleManager]
            EVAL[SkillEvaluator]
            COMP[SkillCompiler]
        end
        subgraph Session[SchneeSession]
            SC[SessionCollector]
            SN[Snapshotter]
            HO[HandoffService]
        end
        subgraph Quality[SchneeQuality]
            DN[DiagnosticNormalizer]
            PA[PatternAnalyzer]
        end
        subgraph Gov[SchneeGovernance]
            SCOP[ScopeResolver]
            POL[PolicyEngine]
            APPR[ApprovalService]
            REV[RevocationService]
            AUD[AuditLog]
        end
    end
    subgraph Memory[SchneeMemory]
        GIT[GitKnowledgeStore]
        LDB[LocalEventStore / SQLite]
        IDX[IndexBuilder]
        SYNC[Reconciler]
    end
    CCA --> EC
    OCA --> EC
    MCPS --> QP
    SKA --> REG
    CTX --> QP
    FB --> DN
    MP --> CA
    EC --> LDB
    LDB --> EP --> CA --> RCA --> GEN --> CDE --> RISK --> VAL
    VAL --> APPR
    APPR --> GIT
    GIT --> IDX --> QP
    QP --> CG --> FUSE --> RR --> PACK -. 結果 .-> CTX
    REG --> LCM
    LCM --> APPR
    DN --> PA
    CA --> PA
    SN --> LDB
    SYNC --> GIT
    SYNC --> LDB
```

> コンポーネント図の矢印は呼び出し/データ供給の一方向を表す（ポート経由の呼び出しを含む）。データの逆流は破線で示す。

## 4. モジュール依存関係

依存方向は内側（shared）から外側（connect/cli）へ一方向とする。循環依存を禁止する。

```mermaid
flowchart TD
    subgraph L0[Layer 0: Foundation]
        SH[shared]
    end
    subgraph L1[Layer 1: Domain services]
        MEM[memory]
        GOV[governance]
        QUAL[quality]
        SES[session]
    end
    subgraph L2[Layer 2: Learning]
        SKL[skill]
        LRN[learning]
        REC[retrieval]
    end
    subgraph L3[Layer 3: Integration]
        CON[connect]
    end
    subgraph L4[Layer 4: Entrypoints]
        CLI[cli]
        MCPEX[mcp]
    end
    SH --> L1
    MEM --> L2
    GOV --> L2
    QUAL --> L2
    SES --> L2
    SKL --> CON
    LRN --> CON
    REC --> CON
    CON --> L4
```

> 図の `-->` は「左の層が右の層から依存される」ことを表す。実際のimport方向は `cli → connect → learning/retrieval/skill → governance/quality/session/memory → shared`。

### 依存ルール（強制）

| ID | ルール |
| --- | --- |
| ARCH-001 | `shared` は他のモジュールをimportしてはならない。 |
| ARCH-002 | `memory` は `shared` のみに依存できる。 |
| ARCH-003 | `learning`、`retrieval`、`skill` は `connect`・`cli` をimportしてはならない。 |
| ARCH-004 | `connect` は学習・検索の内部実装ではなく、公開されたポート／ユースケースのみを呼ぶ。 |
| ARCH-105 | 循環依存を禁止する（dependency-cruiserで検査）。 |
| ARCH-006 | クライアント固有コードは `connect/<client>/` に閉じ込め、共通契約は `connect/contract/` に置く。 |

検査は `dependency-cruiser` をLefthook/CIで実行する（`docs/specifications/quality-gates.md`）。

## 5. 実行形態

| 形態 | 用途 | 実行時間 | 備考 |
| --- | --- | --- | --- |
| Hook短命プロセス | イベント収集、コンテキスト注入 | ミリ秒〜秒 | 重い処理はジョブキューへ |
| MCP Server（stdio） | クライアントからの検索・Skill参照 | セッション中常駐 | 読み取り中心、書込は承認API経由 |
| CLI | セットアップ、承認、評価、同期、Doctor | 任意 | 人間向けの主インターフェース |
| ワーカー（`schnee worker`） | 学習ジョブ、インデックス更新 | バックグラウンド | SQLiteジョブキューを排他リース |
| Plugin | クライアント固有フック | クライアント依存 | 薄いアダプターのみ |

**決定**: P0ではデーモン必須にしない。ワーカーはCLI起動でもよいが、フックからは常に非同期ジョブ登録のみ。P1以降で常駐ワーカーを任意提供する（ADR-0008）。

## 6. 関連ドキュメント

- 学習パイプライン: `docs/specifications/learning-engine.md`
- 検索: `docs/specifications/search-engine.md`
- Skill: `docs/specifications/skill-lifecycle.md`
- 保存: `docs/specifications/data-contracts.md`
- セキュリティ: `docs/specifications/security-model.md`
