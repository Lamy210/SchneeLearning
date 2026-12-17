# 学習エンジン仕様（SchneeLearn）

| 項目 | 値 |
| --- | --- |
| Status | Proposed |
| Version | 0.1 |
| Date | 2026-12-17 |
| Related | ADR-0007, ADR-0008, ADR-0012, ADR-0013, ADR-0014, ADR-0015, ADR-0029, ADR-0030 |
| Requirements | LEARN-001〜LEARN-0xx |

## 1. 目的

開発経験（作業、指摘、成功、失敗、レビュー）から学習候補を生成し、検証・承認を経て再利用可能な知識・Skillへ変換する。学習はモデル再訓練ではなく、明示的でバージョン管理された知識とSkillの更新によって行う。

**非目標**: モデル重みの更新、無承認の知識有効化、LLM出力の無検証の採用。

## 2. 基本原則

| ID | 原則 |
| --- | --- |
| LEARN-001 | イベント収集と学習処理を分離する。フックは収集・登録のみを行い、重い処理は永続ジョブキューで実行する。 |
| LEARN-002 | すべてのイベントでLLMを呼ばない。候補生成は決定的ヒューリスティックを優先し、LLMは任意の拡張とする。 |
| LEARN-003 | 学習内容の正しさは、作業完了やテスト成功のみでは保証されない。根拠、検証、承認を必須とする。 |
| LEARN-004 | 原因分析では、確認済みの事実、推測、仮説を区別して記録する。 |
| LEARN-005 | 学習処理は冪等かつ再実行可能で、途中失敗からチェックポイント再開できる。 |
| LEARN-006 | 学習処理は自分自身の承認ポリシー、品質ゲート、フック設定を変更できない（ADR-0030）。 |

## 3. 経験収集（Event Collection）

### 3.1 収集対象

| ソース種別 | 例 | 信頼度区分 | 主な発生元 |
| --- | --- | --- | --- |
| `prompt.submitted` | ユーザープロンプト | T1 | Claude Code `UserPromptSubmit`、OpenCode `chat.message` |
| `user.correction` | 指摘・訂正・方針変更 | T0（明示訂正として重要） | プロンプト、レビュー、チャット |
| `agent.response` | エージェントの応答 | T2 | クライアントイベント |
| `tool.completed` / `tool.failed` | ツール実行結果 | T1 | `PostToolUse` / `tool.execute.after` |
| `file.changed` | 差分・編集 | T1 | ツール結果、`file.edited` |
| `git.commit` | コミット | T0 | Git |
| `pr.created` / `pr.updated` | Pull Request | T1 | GitHub連携（P1/P0は任意） |
| `review.comment` | レビューコメント | T3（外部本文。裏付けで昇格） | PR/レビュー取込 |
| `lint.diagnostic` | Biome等 | T0（ツール出力） | 品質フィードバック |
| `type.diagnostic` | tsc | T0 | 品質フィードバック |
| `test.result` / `build.result` | Vitest、ビルド | T0 | 品質フィードバック |
| `design.decision` | 設計判断 | T1 | 明示記録、ADR |
| `session.started` / `session.ended` | セッション境界 | T1 | クライアント |
| `subagent.result` | サブエージェント結果 | T2 | `SubagentStop` 等 |
| `session.imported` | 過去セッション取込 | T2 | インポーター（同意必須） |
| `skill.used` / `skill.feedback` | Skill利用と結果 | T1 | アダプター |
| `quality.diagnostic` | 正規化済み診断 | T0/T1 | SchneeQuality |

信頼度区分（T）: T0=ツール/ユーザー明示の一次情報、T1=クライアントの構造化イベント、T2=LLM生成または外部本文、T3=外部の未検証コンテンツ。クライアントが送る値は参考に過ぎず、コアがイベント種別とアダプターIDから再導出する。T3は学習材料にできるが、独立レビューなしに有効化できない。

### 3.2 共通イベントエンベロープ

すべてのイベントは `LearningEvent` として以下を必須とする（正式スキーマは `docs/specifications/data-contracts.md`）。

```ts
interface LearningEvent {
  id: string;              // ev_<ULID>
  schemaVersion: 1;
  type: LearningEventType;
  source: {
    client: "claude-code" | "opencode" | "git" | "cli" | "quality" | "importer" | "system";
    clientVersion?: string;
    trust: "T0" | "T1" | "T2" | "T3";
  };
  sessionId?: string;
  scope: ScopeRef;
  occurredAt: string;      // ISO 8601
  recordedAt: string;
  externalId?: string;     // クライアント側ID
  contentHash: string;     // sha256 of canonical payload
  redaction: RedactionReport;
  payload: LearningEventPayload; // 型ごとの判別共用体
}
```

### 3.3 収集の制約

| ID | 要件 |
| --- | --- |
| LEARN-010 | フック内の処理は、ローカル書込（イベント + ジョブ）と短い検索のみとし、外部LLM・ネットワーク・長時間処理を行ってはならない。 |
| LEARN-011 | イベントは追記専用で保存し、更新・削除は保持ポリシーによる削除のみとする。 |
| LEARN-012 | `event_key` の一意制約で重複取込を防ぐ。正準定義は `docs/specifications/data-contracts.md` §5（クライアント種別・インスタンスID・セッションID・イベント種別・外部ID（なければ時刻/内容ハッシュ））を参照し、独自定義を追加しない。同一キーで内容が異なる場合は単純な重複排除ではなく競合として記録する。 |
| LEARN-013 | 収集時に機密情報（D3）を保存せず、D2はローカル限定・表示時にスコープ検査する。 |
| LEARN-014 | イベントのペイロードはサイズ上限（既定1MB、設定可）を持ち、超過時は切り詰めとその事実を記録する。 |
| LEARN-015 | クライアントがイベントを提供できない場合でも、利用可能な情報（Git、診断、セッションスナップショット）から収集を継続する。 |

### 3.4 候補生成のトリガー（軽量・決定的）

| シグナル | 例 | 生成されうる候補 |
| --- | --- | --- |
| 明示的訂正表現 | 「そうではなく」「今後は」「必須」「禁止」 | Preference/Constraint/Lesson |
| 同一診断の再発 | 同じルールIDが閾値回数以上 | Quality Rule Candidate/Lesson |
| テスト失敗→成功 | 修正前後の差分 | Lesson/Regression Test Candidate |
| リバート・再修正 | 同一ファイルの連続修正 | Negative Knowledge |
| レビュー指摘 | PRコメント | Lesson/Preference |
| 設計判断の記録 | ADR、コメント | Decision |
| Skill利用後の失敗 | `skill.used` + 失敗 | Skill改善候補 |

重要度スコア（0〜1）は、再発性、明示性、影響範囲、検証可能性、新規性の加重和で計算する。重みは設定可能で、根拠を保存する。

## 4. 学習パイプライン

19段階を、実行境界に基づき3フェーズに分ける。

| フェーズ | 段階 | 実行 | LLM |
| --- | --- | --- | --- |
| Ingest | 1 収集, 2 正規化, 3 機密除去, 4 重複排除 | フック/CLI | なし |
| Analyze | 5 Episode化, 6 作業成果分析, 7 指摘・失敗原因分析, 8 候補抽出, 9 一般化, 10 既存比較, 11 矛盾検出, 12 Skill化判定, 13 リスク評価 | ワーカー | 任意（8,9,12） |
| Govern | 14 検証, 15 承認, 16 有効化, 17 索引更新, 18 効果測定, 19 改善/失効 | ワーカー/人間 | 任意（18） |

### 4.1 各段階の定義

| # | 段階 | 入力 | 出力 | 失敗時の扱い | 冪等キー |
| --- | --- | --- | --- | --- | --- |
| 1 | イベント収集 | クライアントイベント、診断、Git | `events` | 記録して継続（収集は最優先） | `event_key` |
| 2 | 正規化 | 生イベント | 正規化イベント | `invalid` として隔離、理由記録 | `event_id` |
| 3 | 機密情報除去 | 正規化イベント | 除去済みイベント + `RedactionReport` | D3は値を除去して保存。全フィールドD3なら破棄し理由を記録 | `event_id` |
| 4 | 重複排除 | 除去済みイベント | 一意イベント | - | `event_key` |
| 5 | Episode化 | 一意イベント | `Episode` | 保留し後続イベントを待つ | `episode_key` |
| 6 | 作業成果分析 | Episode（差分、テスト、ビルド） | `WorkOutcome` | `unknown` として記録 | `episode_id + stage_version` |
| 7 | 指摘・失敗原因分析 | Episode、訂正、診断 | `CauseAnalysis`（fact/inference/hypothesis） | `inconclusive` として保留 | 同上 |
| 8 | 知識候補抽出 | CauseAnalysis、WorkOutcome | `LearningCandidate[]` | 候補なしを記録 | `episode_id + extractor_version` |
| 9 | 一般化 | 候補 | 適用範囲・条件・有効期限付き候補 | 元の狭いスコープで保留 | `candidate_id + generalizer_version` |
| 10 | 既存知識比較 | 候補、既存知識 | 類似度・統合案・重複判定 | 保留 | `candidate_id + knowledge_hash` |
| 11 | 矛盾検出 | 候補、既存知識、スコープ | `Contradiction[]` または `none` | 人間レビューへ | `candidate_id + conflict_set_hash` |
| 12 | Skill化判定 | 候補、再利用性、手順性 | `skillRequired: boolean` + 根拠 | `false` として継続 | `candidate_id + policy_version` |
| 13 | リスク評価 | 候補、影響、実行権限 | `RiskAssessment`（R0/R1/R2） | 保守的にR2 | `candidate_id + risk_policy_version` |
| 14 | 検証 | 候補、根拠、スキーマ | `ValidationResult` | 不合格→候補へ差戻し | `candidate_id + content_hash` |
| 15 | 承認 | 検証済み候補 | `ApprovalRecord` | 保留 | `candidate_id + content_hash` |
| 16 | 有効化 | 承認記録 | Gitレコード（Active） | ロールバック可能に記録 | `knowledge_id + version` |
| 17 | 索引更新 | 有効化済み知識 | 検索インデックス | 再構築 | `knowledge_id + content_hash` |
| 18 | 効果測定 | 利用履歴、再発、成功率 | `EffectivenessReport` | データ不足を記録 | `knowledge_id + window` |
| 19 | 改善/失効 | 効果測定、運用判断 | 更新・統合・失効候補 | 人間へ | `knowledge_id + decision_hash` |

**段階版の採用**: チェックポイントは各段階で採用した `stageVersion` を記録し、下流段階は採用版の出力のみを入力とする。新版で再実行した場合、旧版の出力は `comparisonOnly: true` として保存し、下流へ流さない。採用版の切替は明示操作とし、切替時に未完了ジョブを新しい版で再スケジュールする。

### 4.1.1 段階14-19の責務と処理結果

| 段階 | 主な処理結果 | 主担当Change |
| --- | --- | --- |
| 11 | 矛盾検出。解決不能なら `held` を確定し、段階12以降をスキップ | implement-episode-learning |
| 12 | `skillRequired` の判定 | implement-episode-learning |
| 13 | リスク評価（R0/R1/R2） | implement-episode-learning |
| 14 | 検証（スキーマ・根拠・リスク整合） | implement-episode-learning（候補検証）+ implement-skill-management（Skill検証） |
| 15 | 承認（R0再検証/独立レビュー/人間） | implement-skill-management, implement-git-memory-store |
| 16 | 有効化（Git正本へ） | implement-git-memory-store |
| 17 | 索引更新 | implement-bilingual-search |
| 18 | 効果測定 | implement-feedback-learning（P0: 実行時の利用記録・`EffectivenessReport`）、implement-skill-evolution（P1: 改善・統合）。LearningBenchは評価手法の検証用で、運用データの生成元ではない。 |
| 19 | 改善・失効 | implement-skill-evolution（P1）, implement-git-memory-store |

`held` は段階11で確定し、人間レビューへ渡る。段階14の不合格は候補へ差し戻す。

### 4.2 Episodeの構成

Episodeは以下で関連イベントをまとめる。

- 同一セッション、または近接時刻（既定30分、設定可）
- 同一タスク（プロンプトの主題、ツール対象ファイルの重なり）
- 因果の連鎖（失敗→修正→再テスト）
- サブエージェントの結果は親Episodeへ関連付ける

Episodeは `episode_key = hash(sessionId, taskKey, firstEventId, groupingVersion)` で一意。

### 4.3 原因分析の出力

```ts
interface CauseAnalysis {
  summary: string;
  facts: EvidenceRef[];       // 確認済み
  inferences: { text: string; basis: EvidenceRef[]; confidence: number }[];
  hypotheses: { text: string; testPlan?: string }[];
  rootCause?: string;         // 事実に基づく場合のみ
  confidence: number;
}
```

- `facts` はイベント・診断・差分・テスト結果に直接紐づくもののみ。
- `inferences` は推論であり、承認の主根拠にできない。
- `hypotheses` は未検証であり、回帰テスト候補や追加調査タスクを生む。

### 4.4 一般化の制約

| ID | 要件 |
| --- | --- |
| LEARN-020 | 一般化は適用範囲を広げる操作であり、根拠の範囲を超えてはならない。デフォルトは最小スコープ（component）とする。 |
| LEARN-021 | 全リポジトリ・組織スコープへの昇格は、明示的な承認（R2）を要する。 |
| LEARN-022 | 一時的な要求（「今回だけ」）を永続規則へ自動昇格しない。 |
| LEARN-023 | 有効期限（`expiresAt`）または再評価日（`reviewAfter`）を任意で持てる。期限切れは検索時に無効。 |
| LEARN-024 | 一般化の判断根拠（なぜ広げたか）を `generalizationBasis` に保存する。 |

### 4.5 重複排除と統合

- 完全一致: 正規化後テキストのSHA-256。
- 近似一致: 文字3-gramのMinHash（Jaccard、既定閾値0.85）と意味類似度（Embedding導入時）。
- 既存知識との関係: `duplicate`（統合）、`related`（関連付け）、`contradicts`（矛盾）、`independent`（新規）。
- 統合は既存レコードの新バージョンとして行い、元候補と根拠を `mergedFrom` に残す。無断で内容を書き換えない。

### 4.6 バッチ処理とコスト管理

| ID | 要件 |
| --- | --- |
| LEARN-030 | 学習ジョブはバッチ化し、LLM呼び出しは1バッチあたりの予算上限を持つ。 |
| LEARN-031 | 外部LLMが未設定・失敗・上限超過の場合でも、ヒューリスティックのみで候補生成を継続する（縮退運転）。 |
| LEARN-032 | LLM出力はスキーマ検証し、不正出力は再試行または破棄する。 |
| LEARN-033 | 送信内容は機密区分に従い、D2/D3を送信しない。プロンプトと応答の保存は設定で制御する。 |
| LEARN-034 | モデルID・プロバイダー・トークン数・概算コストをジョブ記録に残す。 |

## 5. 学習成果の分類

独立した `KnowledgeKind` として扱う。フィールドは共通 `KnowledgeRecord` とし、`kind` で意味を分ける。

| Kind | 定義 | 例 | 既定スコープ | 既定リスク | 既定の承認 |
| --- | --- | --- | --- | --- | --- |
| `fact` | 確認済みの事実 | 「Node 24の組込SQLiteはFTS5 trigramを利用できる」 | repo/component | R1（componentかつ決定的根拠はR0） | 独立レビュー（R0は自動） |
| `lesson` | 再発防止・改善の教訓 | 「キャッシュキー変更時は古いエントリの削除方法を書く」 | repo | R1 | 独立レビュー |
| `preference` | ユーザーの継続的な好み | 「回答は箇条書きより表を好む」 | personal/repo | R1 | 独立レビュー（個人スコープはユーザー確認） |
| `decision` | 設計・運用上の決定 | 「SQLiteはWAL運用、端末間共有しない」 | repo/org | R1（orgはR2） | 独立レビュー（orgは人間承認） |
| `procedure` | 再利用可能な手順 | 「リリース手順」 | repo/org | R1（orgはR2） | 独立レビュー（orgは人間承認） |
| `skill` | エージェントが実行可能な知識（Skill本体への参照） | 「PRレビューSkill」 | repo | R2 | 人間承認 |
| `negative_knowledge` | 避けるべき失敗手法 | 「`git add -A` を並列エージェント環境で使わない」 | repo | R1 | 独立レビュー |
| `constraint` | 遵守すべき制約（永続） | 「このリポジトリは外部DB禁止」 | repo/org | R2 | 人間承認 |
| `hypothesis` | 未検証の仮説 | 「遅延はインデックス未使用が原因かもしれない」 | repo | R1（検証済みのみR0） | 独立レビュー |
| `regression_test_candidate` | 回帰テスト候補 | 「同じ入力で再発するテスト」 | repo | R1 | 独立レビュー |
| `quality_rule_candidate` | 品質検査ルール候補 | 「このパターンはBiomeで未検出」 | repo | R1 | 独立レビュー＋設定変更はR2 |

- `hypothesis` は検索時に「未検証」ラベルを必須とし、制約や手順として適用しない。
- 既定リスクは §7.1 の許可/禁止条件に従属する。既定より低いリスクを付ける場合は理由を必須とし、記録する。
- **一時制約（ephemeral）**: セッションスコープの期限付き制約は `durability: "ephemeral"` とし、R0自動承認・自動失効・一般化不可とする。永続的な `constraint`（R2）とは別物であり、セッション終了時に失効する。
- Skill本体は `KnowledgeRecord(kind=skill)` から `SkillRecord` を参照する。二重管理しない。

### 5.1 候補の処理結果

| 結果 | 意味 | 記録 |
| --- | --- | --- |
| `created` | 新しい知識として有効化 | knowledgeId |
| `updated` | 既存知識の新バージョン | knowledgeId + version |
| `merged` | 既存へ統合 | targetId + mergedFrom |
| `held` | 情報不足・矛盾未解決で保留 | reason + 必要な追加情報 |
| `rejected` | 却下 | reason + 却下者 |
| `related` | 既存知識へ関連付け（新規レコードなし） | relatedIds |

すべての結果は候補レコードに追記し、削除しない。

## 6. ユーザー指摘への対応

### 6.1 一時的要求と永続方針の区別

| シグナル | 分類 | 例 |
| --- | --- | --- |
| 「今回だけ」「このタスクでは」 | transient | 一時的なスタイル指定 |
| 「今後は」「常に」「ルールとして」 | persistent | 恒久的な制約 |
| 同種の指摘が複数セッションで再発 | likely persistent | 昇格候補（自動昇格はしない） |
| 明示的訂正（既存知識への反論） | correction | 既存の更新・失効候補 |

**要件**:

- LEARN-040: 一度の指摘を、根拠なしに全リポジトリ・組織スコープへ昇格させない。
- LEARN-041: 明示的訂正は、適用範囲、有効期限、根拠、指摘者、時刻を保持する。
- LEARN-042: 同一セッション内の一時的要求は、セッションスコープの `Constraint`（期限付き）として扱い、永続知識と分離する。

### 6.2 矛盾の解決順序

複数の指摘・知識が矛盾する場合、以下の順に評価する。

0. **失効の事前適用**: 失効した知識は候補から除外する（矛盾解決より前）。
1. **明示的な上書き**: 「以前の指示を上書きする」と明示されたもの。
2. **時系列**: 新しい指摘が古いものを置換（同一スコープ・同一権限・同一信頼度の場合）。
3. **適用範囲**: 狭いスコープ（component）が広いスコープ（org）を上書きできるのは、ポリシーが許す場合のみ。組織のセキュリティ制約は上書き不可。
4. **権限**: 管理者ポリシー > リポジトリ設定 > 個人設定。個人のプライバシー設定は「何を共有するか」を制御する別軸であり、知識内容の勝敗とは独立に適用される。
5. **信頼度**: T0 > T1 > T2 > T3（上記が同等の場合のタイブレーカー）。
6. **保留**: 解決できなければ `held` とし、人間または独立レビューへ。

- LEARN-043: 矛盾の自動解決結果は必ず理由と優先順位の根拠を記録する。
- LEARN-044: 解決不能な矛盾を勝手に片方へ統合しない。
- LEARN-045: 組織の `Constraint` と個人の `Preference` が衝突する場合、制約を適用し、個人には代替を提示する。

### 6.3 指摘の品質

- 指摘者（人間/エージェント）、対象、根拠、感情的表現と技術的内容の分離を記録する。
- 悪意ある・誤ったレビューは T3 として扱い、他根拠と突き合わせるまで有効化しない。

## 7. 承認ルーティング（概要）

詳細は `docs/specifications/skill-lifecycle.md` と ADR-0013。

| リスク | 条件例 | 承認 |
| --- | --- | --- |
| R0 | 低影響、読み取り専用、狭いスコープ、根拠が決定的（例: 検証済み事実） | 自動（独立の決定的再検証＋監査記録＋サンプリング人間監査） |
| R1 | Lesson/Decision/Preference、中影響、実行権限なし | 独立レビュー（別エージェントまたは人間） |
| R2 | Skill実行、Constraint、組織スコープ、外部Skill、高影響 | 人間承認 |

- 承認者は内容ハッシュに束縛される。本文変更後は再承認。
- 自己生成候補を自分で承認できない（生成者と承認者の分離）。単一エージェント環境では人間が承認する。
- 緊急時でも `Revoked` の解除はできない。

### 7.1 R0自動承認の許可条件と禁止条件

**許可（すべて満たす場合のみ）**:

- `fact` または検証済みの `hypothesis` で、根拠が決定的（ツール出力・テスト・コミット）
- スコープが component 以下
- 実行可能コンテンツ・ネットワーク・ポリシー変更を含まない
- fact/inference/hypothesis の分離がスキーマ上満たされる
- リスクポリシー版が承認済みで、独立の決定的再検証に合格
- サンプリング人間監査が記録される

**例外**: セッションスコープの一時制約（`durability: "ephemeral"`、`expiresAt` 必須、一般化不可、セッション外へ注入しない、実行可能コンテンツなし）は R0 を許可する。永続 `constraint` は禁止のまま。

**禁止**:

- Skill（実行権限の有無を問わず）、永続 `constraint`、組織スコープ、外部由来コンテンツ
- 推論のみを根拠とする候補、矛盾が未解決の候補
- 制御プレーン（ポリシー・品質設定・フック）に影響する候補
- 承認者IDが生成者と同一

### 7.2 根拠の独立性と自己循環の防止

| ID | 要件 |
| --- | --- |
| LEARN-035 | 同一の情報源から派生した複数の証拠を独立した根拠として数えない。根拠の `sourceGroup` を記録し、同一グループは1票として扱う。 |
| LEARN-036 | AI生成の知識を別のAI処理が再引用して信頼度を上げることを禁止する。引用元が学習生成物である場合、信頼度は元の根拠を超えない。 |
| LEARN-037 | 失敗の原因を、モデル・仕様・環境・ツール・知識自体・不明 に分類して記録する。分類は推測を含む場合その旨を明示する。 |
| LEARN-038 | 新しい知識を作る前に、既存知識・Skillの更新で足りないかを判定する。新規作成より更新を優先し、その判断を記録する。 |

## 8. 効果測定と改善

| ID | 要件 |
| --- | --- |
| LEARN-050 | 知識の利用回数、適用後の成功率、同一指摘の再発率、検索ヒット率を記録する。 |
| LEARN-051 | 効果測定は因果を断定せず、相関と限界を記録する。 |
| LEARN-052 | 効果が確認できない、または悪化した知識は `reviewAfter` を過ぎた時点で改善・失効候補になる。 |
| LEARN-053 | 失効・置換は削除ではなく状態変更で行い、履歴を保持する。 |

## 9. 受入条件

| ID | 条件 |
| --- | --- |
| LEARN-AC-01 | 同一イベントの二重投入で候補が重複しない（冪等性テスト）。 |
| LEARN-AC-02 | LLM無効でも、ヒューリスティックのみで候補生成が動作する。 |
| LEARN-AC-03 | 一時的要求が永続スコープへ自動昇格しないテストが通る。 |
| LEARN-AC-04 | 矛盾候補が勝手に統合されず `held` になる。 |
| LEARN-AC-05 | 候補の本文変更後、既存承認が無効になる。 |
| LEARN-AC-06 | パイプライン途中失敗→再実行で重複レコードが生まれない。 |
| LEARN-AC-07 | 事実・推測・仮説がスキーマ上区別され、仮説が制約として適用されない。 |

## 10. 未決事項

- LLMによる一般化の最適プロンプトと検証方法（LearningBenchで比較）。
- Episodeの時間窓・タスクキーの最適値（評価で調整）。
- 近似重複の閾値（MinHash Jaccard 0.85は暫定）。
- 効果測定の統計手法（サンプルサイズ不足時の扱い）。
