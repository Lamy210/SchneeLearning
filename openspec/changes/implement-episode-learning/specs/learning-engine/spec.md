## ADDED Requirements

### Requirement: イベントをEpisodeへまとめる
`LEARN-080` 関連イベントは、セッション、タスク、ファイルの重なり、時間的近接、因果連鎖によって `Episode` へまとめなければならず（SHALL）、安定した `episode_key` とグループ化バージョンを記録しなければならない（SHALL）。

#### Scenario: 失敗から修正へ
- **WHEN** テストが失敗し、エージェントがファイルを編集し、窓内でテストが成功する
- **THEN** 3つのイベントは同一Episodeに属する

#### Scenario: 無関係なセッション
- **WHEN** 共有タスクもファイルもない別セッションのイベントである
- **THEN** 別Episodeになる

#### Scenario: 遅延イベント
- **WHEN** Episodeが閉じた後に関連イベントが届く
- **THEN** グループ化ポリシーに従って関連付けるか、リンクされた新Episodeを開始し、判断を記録する

### Requirement: 作業成果を分析し、成功と仮定しない
`LEARN-081` パイプラインは観測された成果（差分、テスト、ビルド、レビュー）を記録しなければならず（SHALL）、作業完了やテスト成功を学習内容の正しさの証明として扱ってはならない（SHALL NOT）。

#### Scenario: テスト成功
- **WHEN** 変更後にテストが成功する
- **THEN** 成果は限界付きの証拠として記録され、候補はなお検証を要する

#### Scenario: 成果が不明
- **WHEN** テストもビルドも変更をカバーしない
- **THEN** 成果は `unknown` となり、候補のリスクは下がらない

### Requirement: 原因分析は事実・推論・仮説を分離する
`LEARN-082` 原因分析は、事実に証拠参照を付け（SHALL）、推論には根拠と確信度を付け（SHALL）、仮説には未検証であることと任意の検証計画を付けなければならない（SHALL）。

#### Scenario: 推論のみの根本原因
- **WHEN** 原因が診断やテストで確認されていない
- **THEN** 推論または仮説として記録され、R0/R1承認の唯一の根拠にはできない

#### Scenario: 証拠の紐づけ
- **WHEN** 事実を記録する
- **THEN** 少なくとも1つのイベント、診断、コミット、テスト結果を参照する

### Requirement: 候補抽出はヒューリスティック優先
`LEARN-083` 候補抽出は、決定的ルール（明示的訂正、再発、失敗→成功、リバート、レビュー、設計判断、Skill失敗）をLLMより先に実行しなければならず（SHALL）、根拠因子付きの重要度スコアを生成しなければならない（SHALL）。

#### Scenario: LLM無効
- **WHEN** LLMが設定されていない
- **THEN** ルールから候補が生成される

#### Scenario: LLM予算超過
- **WHEN** バッチごとのLLM予算を使い切る
- **THEN** 残りのEpisodeはヒューリスティックで処理され、縮退が記録される

#### Scenario: 低シグナル
- **WHEN** フォーマットのみの診断が1回発生する
- **THEN** 知識候補は生成されない

### Requirement: 一般化は根拠を超えない
`LEARN-084` 一般化は根拠のある最小スコープから開始し（SHALL）、`generalizationBasis` を記録し（SHALL）、リポジトリ全体・組織スコープへの昇格にはR2承認を要求しなければならない（SHALL）。

#### Scenario: 広範な昇格
- **WHEN** 1コンポーネントの候補を組織スコープへ昇格する
- **THEN** 人間承認が必要で、根拠が保存される

#### Scenario: 根拠が1ファイル
- **WHEN** 証拠が1ファイルのみをカバーする
- **THEN** 既定スコープはそのファイルを含むコンポーネントであり、リポジトリではない

### Requirement: 作成前に既存知識と比較する
`LEARN-085` 候補は、完全ハッシュ、近似重複、利用可能なら意味類似で既存知識と比較し（SHALL）、duplicate/related/contradicts/independent を判定し（SHALL）、統合時は元の証拠を保持しなければならない（SHALL）。

#### Scenario: 完全重複
- **WHEN** 正規化テキストのハッシュが有効なレコードと一致する
- **THEN** 候補は重複せず統合または関連付けされる

#### Scenario: 近似重複
- **WHEN** Jaccard類似度が設定閾値を超える
- **THEN** 対象ID付きで統合レビューに回る

#### Scenario: 暗黙の上書き
- **WHEN** 統合が既存内容を変更する
- **THEN** `mergedFrom` 付きの新バージョンが作られ、旧版が残る

### Requirement: 矛盾を検出して保留する
`LEARN-086` パイプラインは同一有効スコープの矛盾する有効知識を検出しなければならず（SHALL）、解決不能な競合は `held` として人間または独立レビューへ回さなければならない（SHALL）。

#### Scenario: 相反する制約
- **WHEN** 同一スコープの2つの有効な制約が競合する
- **THEN** 候補は保留され、両方のレコードが報告される

#### Scenario: 解決可能な競合
- **WHEN** 明示的な上書きが存在する
- **THEN** 解決結果が理由とともに記録される

### Requirement: Skill化の必要性は根拠で判断する
`LEARN-087` 候補は、明確なトリガーを持つ再利用可能・実行可能な手順を表す場合にのみ `skillRequired` とし（SHALL）、判断とポリシー版を記録しなければならない（SHALL）。

#### Scenario: 再利用可能な手順
- **WHEN** 修正パターンが複数ファイルで反復し手順を持つ
- **THEN** Lessonに加えて（または代えて）Skill候補が提案される

#### Scenario: 単純な事実
- **WHEN** 候補が1行の事実である
- **THEN** `skillRequired` は false になる

### Requirement: リスクは保守的に評価する
`LEARN-088` 各候補は理由付きでR0/R1/R2を割り当てなければならず（SHALL）、不明または高影響の場合はR2を既定とし（SHALL）、リスクポリシー版を記録しなければならない（SHALL）。

#### Scenario: 影響不明
- **WHEN** スコープや副作用を判断できない
- **THEN** リスクはR2になる

#### Scenario: 実行可能なSkill
- **WHEN** 候補がスクリプト実行やファイル変更を行う
- **THEN** リスクは少なくともR2になる

### Requirement: 候補の処理結果は追記専用
`LEARN-089` 各候補は先行する判断を削除せず、処理結果と理由を記録しなければならない（SHALL）。

#### Scenario: 却下された候補
- **WHEN** レビュー担当が候補を却下する
- **THEN** 却下理由と担当者が保存され、レコードは問い合わせ可能なまま残る

#### Scenario: 後からの統合
- **WHEN** 保留中の候補が新しい証拠で統合される
- **THEN** 以前の `held` の結果が履歴に残る

### Requirement: R0の自動承認は独立に再検証される
`LEARN-090` 候補がR0と評価された場合、独立した決定的チェックが根拠とリスク制約を再検証した後にのみ自動承認しなければならず（SHALL）、サンプリングによる人間監査を記録しなければならない（SHALL）。R0は fact または検証済み hypothesis で、根拠が決定的、スコープが component 以下、実行可能コンテンツ・ネットワーク・ポリシー変更を含まない場合に限る。Skill、constraint、組織スコープ、外部由来、推論のみの根拠、未解決の矛盾は R0 にしてはならない（SHALL NOT）。

#### Scenario: 根拠の不一致
- **WHEN** 独立チェックが欠落または非決定的な根拠を見つける
- **THEN** 自動承認せずR1レビューへ回す

#### Scenario: サンプリング監査
- **WHEN** R0承認が蓄積する
- **THEN** 設定されたサンプルが人間監査キューに登録され、記録される

### Requirement: Evidence sources are counted independently
`LEARN-091` Evidence derived from the same source SHALL be grouped and counted once (`sourceGroup`), so copied information cannot act as multiple independent supports.

#### Scenario: Copied review and prompt
- **WHEN** the same sentence appears in a prompt and in a review copied from it
- **THEN** it counts as one evidence group

#### Scenario: Independent test
- **WHEN** a test independently confirms the cause
- **THEN** it is a separate evidence group

### Requirement: Generated knowledge cannot self-cite
`LEARN-092` AI-generated knowledge SHALL NOT raise confidence by being re-cited by another AI step; confidence SHALL NOT exceed the original evidence.

#### Scenario: Re-citation
- **WHEN** a generated lesson is cited by a later summarizer as evidence
- **THEN** its confidence does not increase and the origin is recorded

### Requirement: Failure causes are classified
`LEARN-093` Cause analysis SHALL classify failures as model, specification, environment, tool, knowledge, or unknown, and SHALL mark uncertain classifications.

#### Scenario: Flaky environment
- **WHEN** a test fails intermittently due to environment
- **THEN** it is classified as environment (or unknown) and not turned into a code lesson

### Requirement: Updating existing knowledge is preferred
`LEARN-094` Before creating new knowledge, the pipeline SHALL decide whether an existing knowledge record or skill can be updated, and SHALL record the decision.

#### Scenario: Near duplicate exists
- **WHEN** a near-duplicate active lesson exists
- **THEN** an update/merge candidate is produced instead of a new record
