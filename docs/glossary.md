# 用語集

| 用語 | 定義 | 参照 |
| --- | --- | --- |
| 知識（Knowledge） | 承認・失効の対象となる検証可能な学習成果。`KnowledgeRecord`。 | `data-contracts.md` §4 |
| 知識種別（KnowledgeKind） | Fact / Lesson / Preference / Decision / Procedure / Skill / Negative Knowledge / Constraint / Hypothesis / Regression Test Candidate / Quality Rule Candidate。 | `learning-engine.md` §5 |
| イベント（LearningEvent） | 経験の最小単位。追記専用で保存される。 | `data-contracts.md` §5 |
| Episode | 関連イベントを時間・タスク・ファイル・因果でまとめた処理単位。 | `learning-engine.md` §4.2 |
| 候補（LearningCandidate） | Episode から抽出された、知識化前の提案。処理結果（作成/更新/統合/保留/却下/関連付け）を持つ。 | `data-contracts.md` §6 |
| Skill | エージェントが実行できる手順とリソース。`SKILL.md`（標準）+ `schnee.skill.json`（独自）。 | `skill-lifecycle.md` |
| lineage（系譜） | 同一Skillのバージョン系列。Activeは系譜ごとに高々1つ。 | `skill-lifecycle.md` §3 |
| スコープ（ScopeRef） | personal / organization / repository / component / session（一時）。 | `data-contracts.md` §2 |
| R0 / R1 / R2 | リスク区分。自動承認 / 独立レビュー / 人間承認。 | ADR-0013 |
| T0〜T3 | 情報の信頼度。ツール/ユーザー明示 → クライアント構造化 → LLM/外部本文 → 未検証外部。 | `learning-engine.md` §3.1 |
| Active | 検索・ロード可能な承認済み状態。Skillでは唯一のロード可能状態。 | `skill-lifecycle.md` §5 |
| Quarantined | 検疫状態。検索・ロード・スクリプト実行を拒否。復帰には新承認。 | `security-model.md` |
| 失効（Revocation） | 承認より優先される無効化。削除ではなく状態変更で履歴を保つ。 | ADR-0015 |
| 承認（Approval） | 内容のガバナンス射影に束縛された、追記専用の記録。 | `data-contracts.md` §9 |
| 監査チェーン | `prevHash` で連結された承認・失効記録。 |
| アーム（Arm） | 検索方式の単位（exact / bm25 / trigram / instr / feature / dictionary / dense）。 | `search-engine.md` §3 |
| RRF | Reciprocal Rank Fusion。アームの順位を `w/(k+rank)` で融合する。生スコアは加算しない。 | ADR-0020 |
| noAnswer | 関連知識が閾値未満のときに返す判定。空の文脈を注入しない。 | `SRCH-038` |
| 正準リゾルバー | 矛盾・競合の統一解決順序。失効の事前適用から始まる。 | `learning-engine.md` §6.2 |
| セッションスナップショット | クライアント非依存の作業状態。引き継ぎの単位。 | `session-management.md` |
| 検証証跡（Attestation） | コミットSHAに紐づくローカル検証記録。正しさの証明ではない。 | `quality-gates.md` §5 |
| RecallBench | 検索評価基盤。 | `evaluation/recallbench.md` |
| LearningBench | 学習評価基盤。 | `evaluation/learningbench.md` |
| D0〜D3 | データ区分。公開 / 内部 / 機密 / 秘密（D3は保存しない）。 | `security-model.md` §3 |
| 制御プレーン | ポリシー、品質ゲート、フック、承認など、学習が変更できない設定群。 | `SEC-INV-016` |
