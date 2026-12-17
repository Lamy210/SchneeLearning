## Why

承認済みのLessonやProcedureから、再利用可能なSkillを生成・評価・進化させる仕組みが必要。Skillの自動昇格は危険なので、生成・評価・承認・ロールバックを分離する。確定方針5・6・10とADR-0012に基づく。

## What Changes

- 承認済み知識からSkill候補をコンパイルする（決定的テンプレート優先、LLM任意）。
- 日英のSkill生成（原文保持、翻訳は派生）を実装する。
- Skill評価（適用成功率、非適用タスクへの誤適用、回帰）を実装する。
- 更新・統合を新バージョンとして行い、承認を要求する。
- ロールバックを過去内容からの新バージョンとして実装する。
- 進化の履歴と効果測定を実装する。

## Capabilities

### New Capabilities

### Modified Capabilities

- `skills`: コンパイル、バイリンガル生成、評価、進化、ロールバックを追加する。

## Impact

- `src/skill/compiler/`, `src/skill/evolution/`
- `implement-learning-benchmark` と `implement-retrieval-benchmark` の一部を評価に使う。
- 自動でActiveにしない。
