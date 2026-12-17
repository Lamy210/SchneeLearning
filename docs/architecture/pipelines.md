# パイプラインアーキテクチャ

| 項目 | 値 |
| --- | --- |
| Status | Proposed |
| Date | 2026-12-17 |
| Related | ADR-0007, ADR-0008, ADR-0012, ADR-0016, ADR-0020 |

学習、検索、Skillライフサイクルの3パイプラインを示す。各段階の正式要件は `docs/specifications/learning-engine.md`、`docs/specifications/search-engine.md`、`docs/specifications/skill-lifecycle.md` にある。

## 1. 学習パイプライン

収集（速い・決定的・フック内）と学習（遅い・LLM任意・バックグラウンド）を分離する。

```mermaid
flowchart TD
    A[1. イベント収集<br/>hook / import / diagnostics] --> B[2. 正規化<br/>schema validation, NFKC for matching]
    B --> C[3. 機密情報除去<br/>redact secrets/PII]
    C --> D[4. 重複排除<br/>content hash + near-dup]
    D --> E[(SQLite event log<br/>append-only)]
    E --> F[5. Episode化<br/>session/task/files/time]
    F --> G[6. 作業成果の分析<br/>diff, tests, build]
    G --> H[7. 指摘・失敗の原因分析<br/>fact / inference / hypothesis を分離]
    H --> I[8. 知識候補抽出<br/>heuristics first, LLM optional]
    I --> J[9. 一般化<br/>scope/expiry/conditions]
    J --> K[10. 既存知識との比較<br/>similarity/merge]
    K --> L[11. 矛盾検出]
    L --> M[12. Skill化の必要性判定]
    M --> N[13. リスク評価<br/>R0/R1/R2]
    N --> O[14. 検証<br/>schema, evidence, tests]
    O --> P[15. 承認<br/>auto / independent / human]
    P --> Q[16. 有効化<br/>Git canonical record]
    Q --> R[17. 検索インデックス更新]
    R --> S[18. 利用後の効果測定]
    S --> T[19. 改善または失効]
    T --> K
    P -. 却下/保留 .-> U[(候補履歴)]
    O -. 不合格 .-> U
```

### 段階ごとの実行モデル

| 段階 | 実行場所 | 決定性 | 外部LLM | 冪等キー |
| --- | --- | --- | --- | --- |
| 1-4 | フック/CLI | 決定的 | なし | イベントID + content hash |
| 5-13 | ワーカー | 準決定的 | 任意 | Episode ID + pipeline version |
| 14-15 | ワーカー/承認者 | 決定的（記録） | なし | 候補ID + content hash |
| 16 | 承認サービス | 決定的（記録） | なし | knowledge_id + version |
| 17 | ワーカー | 決定的 | なし | 知識ID + content hash |
| 18-19 | ワーカー/人間 | 統計 | 任意 | 知識ID + 評価期間 |

**原則**:

- フック内では1-4のみ。登録は単一トランザクションで行い、処理はジョブキューへ。
- LLM呼び出しは段階8・9・12・18に限定し、設定で無効化できる。無効時はヒューリスティックで継続する。
- 各段階は前段の出力を保存し、途中再実行できる（チェックポイント）。
- 同一入力の再実行は新規レコードを生まない（冪等）。

## 2. 検索パイプライン

完全一致・全文・N-gram・Embeddingのスコアを直接加算せず、順位融合（RRF）を用いる。

```mermaid
flowchart LR
    Q[クエリ] --> N[正規化・原文保持]
    N --> QA[クエリ解析<br/>言語/種別/識別子/エラーコード/パス/ルールID]
    QA --> PL[QueryPlanner]
    PL --> F1[スコープ・権限フィルタ<br/>有効性フィルタ]
    F1 --> A1[Exact arm<br/>identifier/path/rule/error code]
    F1 --> A2[FTS5 BM25 arm<br/>segmented text]
    F1 --> A3[FTS5 Trigram arm<br/>substring/CJK]
    F1 --> A4[Feature Hashing arm<br/>char 2-3gram + word TF-IDF]
    F1 --> A5[Dictionary expansion arm<br/>JA↔EN terms]
    F1 --> A6[Dense arm P1<br/>multilingual-e5-small]
    A1 --> RRF[RRF fusion<br/>per-arm weights, k=60]
    A2 --> RRF
    A3 --> RRF
    A4 --> RRF
    A5 --> RRF
    A6 --> RRF
    RRF --> RER[再ランキング<br/>heuristic→cross-encoder P2]
    RER --> MMR[MMR 多様性]
    MMR --> DD[重複・矛盾排除<br/>有効性再確認]
    DD --> TB[トークン予算パッキング]
    TB --> OUT[SearchHit + 根拠]
    OUT --> USE[利用記録]
```

### アームの責務

| アーム | 主な対象 | 長所 | 制約 |
| --- | --- | --- | --- |
| Exact | 識別子、パス、エラーコード、ルールID | 高精度・決定的 | 表記揺れに弱い |
| FTS5 BM25 | 自然言語（英）、分割済み日本語 | 標準的、高速 | 日本語は事前分割が必要 |
| FTS5 Trigram | 日本語、部分一致、コード片 | CJKに頑健、3文字以上 | 2文字以下は別処理 |
| Feature Hashing | 表記揺れ、短いクエリ、語彙外 | モデル不要、軽量 | 意味理解はしない |
| Dictionary | 日英技術用語、略語 | 説明可能 | 辞書カバレッジ依存 |
| Dense（P1） | 言語横断の意味一致 | 日英横断 | モデルサイズ・速度・任意依存 |

**重要**: Embeddingなしでも Exact + BM25 + Trigram + Feature Hashing + Dictionary で基本検索が成立する（P0要件）。日英の「意味」を跨ぐ検索はEmbedding導入まで限定的であることをUI/ドキュメントで明示する（`docs/specifications/search-engine.md` の対応表）。

### ランキング統合

- 各アームは順位付きリストを返す。生スコアはアーム間で比較しない。
- `score = Σ w_arm / (k + rank_arm)`（RRF、k=60）。重みは初期値を定め、RecallBenchで調整する。
- Exact一致はRRFとは別に「決定的タイブレーク」として扱い、同一RRFスコア時に優先する。
- 再ランキングは融合後に行い、スコアの意味を混在させない。

## 3. Skillライフサイクル

状態と遷移の正式定義は `docs/specifications/skill-lifecycle.md`。ここでは概要のみ。

```mermaid
stateDiagram-v2
    [*] --> Captured
    Captured --> Candidate: normalize+classify
    Candidate --> Validating: schema/evidence check
    Validating --> PendingReview: validation passed
    Validating --> Candidate: fixable issues
    Validating --> Rejected
    PendingReview --> PendingApproval: independent review passed
    PendingReview --> Candidate: changes requested
    PendingApproval --> Active: approval bound to content hash
    PendingApproval --> Rejected: human rejects
    Active --> Quarantined: incident/security signal
    Quarantined --> Active: cleared with new approval
    Quarantined --> Revoked: confirmed issue
    Active --> Superseded: replacement active
    Active --> Deprecated: no longer recommended
    Active --> Revoked: policy/user revocation
    Deprecated --> Archived
    Superseded --> Archived
    Revoked --> Archived
    Archived --> [*]
    Rejected --> Archived
```

**不変条件（要点）**:

- `Active` 以外はクライアントにロードされない。
- 承認は内容ハッシュに束縛され、本文変更で自動的に無効になる。
- `Revoked` は終端。再有効化は新しいIDでのみ行う。
- 状態更新は楽観的ロック（version）で競合を検出する。

## 4. セッション引き継ぎ

シーケンス図は `docs/architecture/session-handoff.md`。

## 5. 決定事項と未決事項

| 種別 | 内容 |
| --- | --- |
| 決定 | 収集と学習の分離、RRFによる融合、Embedding任意、Skill状態機械の採用 |
| 未決 | RRFの重み初期値、FTS5の日本語分割方式の最終比較、Embedding導入閾値（RecallBenchの結果で決定） |
