## Why

学習エンジンの要件・データ分類・パイプライン契約を先に固めないと、ストレージ、検索、Skill管理がそれぞれ独自の学習モデルを持ってしまう。確定方針5・6・7・12と、プライバシー・誤学習防止の要件を最初の契約として確立する。

## What Changes

- `LearningEvent` の分類と共通エンベロープ、収集と学習処理の分離を定義する。
- 19段階の学習パイプライン契約（チェックポイント、冪等性、LLM任意）を定義する。
- 知識種別（Fact/Lesson/Preference/Decision/Procedure/Skill/Negative Knowledge/Constraint/Hypothesis/Regression Test Candidate/Quality Rule Candidate）と候補の処理結果を定義する。
- 事実・推論・仮説の分離、一時的要求と永続方針の区別、矛盾の解決順序を定義する。
- 取込時の機密分類・除去（D0-D3）とレポート形式を定義する。

## Capabilities

### New Capabilities

- `learning-engine`: 経験収集、学習パイプライン、知識分類、訂正・矛盾処理、プライバシーに配慮した取込。
- `security`: データ分類、機密除去、信頼境界の不変条件。

### Modified Capabilities

## Impact

- 後続の `implement-local-event-store`、`implement-episode-learning`、`implement-feedback-learning`、`implement-quality-feedback-collection` が本契約に依存する。
- ZodスキーマとTypeScript型の基盤（`src/shared`）。
- 外部LLMは既定で無効。追加依存なし。
