## Why

イベントを集めるだけでは学習にならない。関連イベントをEpisodeへまとめ、作業成果と原因を分析し、再利用可能な知識候補へ変換する中核パイプラインが必要。確定方針5と誤学習防止要件に基づく。

## What Changes

- Episode化（セッション、タスク、ファイル、時刻、因果）を実装する。
- 作業成果（差分、テスト、ビルド）と原因分析（fact/inference/hypothesis）を実装する。
- 決定的ヒューリスティックによる候補抽出、一般化、既存知識比較、矛盾検出、Skill化判定、リスク評価を実装する。
- 候補の処理結果（作成・更新・統合・保留・却下・関連付け）を追記する。
- バッチ処理、LLM任意、予算上限、縮退を実装する。

## Capabilities

### New Capabilities

### Modified Capabilities

- `learning-engine`: Episode分析から候補生成までのパイプライン段階5-13を追加する。

## Impact

- `src/learning/`
- `implement-feedback-learning` と `implement-quality-feedback-collection` が本Changeの候補生成を利用する。
- 外部LLMなしで動作する。
