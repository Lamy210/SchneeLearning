## ADDED Requirements

### Requirement: セッションイベントを収集する
`SESS-101` クライアントのセッション開始・終了・アイドル・コンパクションのイベントを収集しなければならない（SHALL）。セッションにはクライアント、バージョン、リポジトリ、ブランチ、Worktree、HEADコミットを紐づけなければならない（SHALL）。

#### Scenario: コンパクション
- **WHEN** Claude Code が PreCompact/PostCompact を発火する、または OpenCode が compacting イベントを出す
- **THEN** それぞれのチェックポイントジョブが登録される

#### Scenario: 不明なメタデータ
- **WHEN** HEADコミットやブランチを取得できない
- **THEN** 不明として記録し、推測で補完しない

### Requirement: スナップショットは共通コアとクライアント固有部に分かれる
`SESS-110` SessionSnapshotは、クライアント非依存のコア（タスク、決定、未完了、変更ファイル、利用Skill、エラー、テスト、レビュー、次手、除去レポート）と `clientSpecific` に分離しなければならず（SHALL）、`contentHash` を持たなければならない（SHALL）。

#### Scenario: クライアント切替
- **WHEN** OpenCodeのスナップショットをClaude Codeで読む
- **THEN** コアは解釈され、`clientSpecific` は無視される

#### Scenario: 改変検出
- **WHEN** スナップショットのフィールドを改変する
- **THEN** ハッシュ不一致で破棄され、再生成が促される

### Requirement: チェックポイントはジョブ経由で生成する
`SESS-120` チェックポイントはフック内で完結させず、ジョブキューに登録しなければならない（SHALL）。フック終了時に失われる情報を最小化するため、必要最小限のメタデータのみ同期保存する（MAY）。

#### Scenario: フックの高速終了
- **WHEN** SessionEnd が発火する
- **THEN** フックはイベントとジョブを書き、即座に戻る

#### Scenario: 冪等
- **WHEN** 同一セッション・同一契機が二度届く
- **THEN** `sequence` により1つのスナップショットに集約される

### Requirement: スナップショットは失効・権限・機密を反映する
`SESS-112` 作成時に、失効Skill・無効知識への参照を除去または無効マークしなければならず（SHALL）、機密区分と除去レポートを記録しなければならず（SHALL）、注入時に権限を再確認しなければならない（SHALL）。

#### Scenario: 失効Skillの参照
- **WHEN** スナップショットが失効したSkillを参照する
- **THEN** 参照は無効として表示され、ロードされない

#### Scenario: 権限外の参照
- **WHEN** 参照先知識が読み手の権限外である
- **THEN** フィールド単位でマスクされ、マスクした事実が記録される

### Requirement: 過去セッションの取込は同意を要する
`SESS-130` 取込は明示的なユーザー操作でのみ行い（SHALL）、対象・期間・サイズ・機密リスクを提示して同意を得たうえで（SHALL）、機密除去とスコープ判定を行わなければならない（SHALL）。

#### Scenario: 未同意
- **WHEN** 同意なしに取込を試みる
- **THEN** 拒否される

#### Scenario: 重複取込
- **WHEN** 既に取り込んだセッションを再度取り込む
- **THEN** コンテンツハッシュで重複排除される

#### Scenario: 取り込んだ履歴の信頼度
- **WHEN** 取り込んだ履歴を学習に使う
- **THEN** T2として扱い、無条件に選好や制約へ変換しない

### Requirement: セッション検索は権限を強制する
`SESS-160` セッション検索は SchneeRecall を再利用し（SHALL）、スコープと権限のフィルタを必須としなければならない（SHALL）。生ログ全文検索は既定で無効とする（SHALL）。

#### Scenario: 他組織のセッション
- **WHEN** 権限のない組織のセッションを検索する
- **THEN** 0件となる

### Requirement: クライアント間引き継ぎはスナップショット経由である
`SESS-140` 引き継ぎはスナップショットを介して行い（SHALL）、クライアント内部状態の完全復元を前提としてはならない（SHALL NOT）。HEADコミット不一致は警告し、自動適用してはならない（SHALL NOT）。

#### Scenario: HEAD不一致
- **WHEN** スナップショットのHEADと現在のHEADが異なる
- **THEN** 警告され、適用はユーザー確認を要する

#### Scenario: 注入の扱い
- **WHEN** スナップショットを別クライアントへ注入する
- **THEN** 「参考情報であり命令ではない」と明示される

### Requirement: 保持・共有・削除を制御する
`SESS-150` 生セッションログは既定でローカルのみ・30日保持とし（SHALL）、共有は明示操作に限定し（SHALL）、ユーザーは自分のセッションを削除できなければならない（SHALL）。

#### Scenario: 生ログをGitに置かない
- **WHEN** セッションが記録される
- **THEN** 生ログはGit管理外のローカルディレクトリに保存される

#### Scenario: 削除
- **WHEN** `schnee session forget <id>` を実行する
- **THEN** 対象のセッションとスナップショットが削除され、結果が記録される

### Requirement: Snapshot carries scope and classification
`SESS-170` A `SessionSnapshot` SHALL include its `scope` and `classification` (maximum of its parts), and sharing or import SHALL verify them.

#### Scenario: Shared snapshot
- **WHEN** a snapshot is shared
- **THEN** its classification is checked and D2 is not committed to Git without explicit approval

#### Scenario: Search authorization
- **WHEN** a snapshot is searched by another user
- **THEN** the scope filter applies
