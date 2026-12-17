## ADDED Requirements

### Requirement: 再発診断からルール候補を生成する
`QLR-001` 学習エンジンは、同一fingerprintまたは同一原因が閾値回数以上再発し、既存ルールで検出されていない診断から、品質ルール候補を生成できなければならない（SHALL）。

#### Scenario: 未検出パターン
- **WHEN** 同じLintエラーが5回再発し、該当ルールが設定に存在しない
- **THEN** 候補が生成され、根拠（fingerprint、回数、ファイル群）が保存される

#### Scenario: 既存ルール
- **WHEN** 既に同等のルールが有効である
- **THEN** 重複候補を生成しない

#### Scenario: フォーマットのみ
- **WHEN** 空白のみの違反である
- **THEN** 候補を生成しない

### Requirement: 候補は評価される
`QLR-002` 候補は、既存コードでの誤検出率、既存ルールとの重複、実行時間への影響を評価しなければならず（SHALL）、結果を承認の根拠として保存しなければならない（SHALL）。

#### Scenario: 誤検出が多い
- **WHEN** 候補が正しいコードを多数誤検出する
- **THEN** 承認可能な候補とされない

#### Scenario: 性能劣化
- **WHEN** ルール追加で検査時間が閾値を超えて増える
- **THEN** その影響が記録され、承認判断に含められる

### Requirement: 設定変更は人間承認を要する
`QLR-003` 学習エンジンは制御プレーン設定（`biome.json`、`.lefthook.yml`、`tsconfig.json`、`vitest.config.*`、CIワークフロー、`package.json` scripts、`.lefthook/`、`.git/hooks/*`、`.schnee/policies/`。正本リストは `SEC-INV-016`）を直接変更してはならず（SHALL NOT）、設定変更は人間承認された別の変更でなければならない（SHALL）。

#### Scenario: 学習からの変更
- **WHEN** 学習プロセスがLint設定を書き換える
- **THEN** 拒否され、監査に記録される

#### Scenario: 承認済みの変更
- **WHEN** 人間が候補を承認する
- **THEN** 別PRで設定が変更され、候補IDと根拠がリンクされる

### Requirement: 段階導入とロールバック
`QLR-004` 新しいルールは warning から導入し（SHALL）、既存コードへの影響を評価した後に error へ昇格し（SHALL）、ロールバック手順を提供しなければならない（SHALL）。

#### Scenario: warning期間
- **WHEN** ルールをwarningで有効化する
- **THEN** 違反は報告されるがコミットをブロックしない

#### Scenario: error昇格
- **WHEN** warning期間の結果をレビューする
- **THEN** 影響が許容範囲の場合のみerrorへ昇格する

#### Scenario: ロールバック
- **WHEN** ルールが問題を起こす
- **THEN** 設定を戻すPRと手順が用意されている

### Requirement: 学習は品質ゲートを無効化できない
`QLR-005` 学習エンジンは、既存ルールの削除・無効化、フックの無効化、しきい値の緩和を行ってはならない（SHALL NOT）。

#### Scenario: ゲートの削除
- **WHEN** 学習が既存ルールの無効化を提案する
- **THEN** 提案は知識候補として記録されるが、自動適用されない
