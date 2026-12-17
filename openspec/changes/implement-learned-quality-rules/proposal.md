## Why

繰り返す診断から、既存のLintで検出できないパターンを品質ルールとして学習できれば、再発を仕組みで防げる。ただし品質ゲートの設定は学習が無断で変えてはならない。人間の承認と段階的導入が必要。

## What Changes

- 再発診断から品質ルール候補を学習・生成する。
- 候補の妥当性（誤検出、既存ルールとの重複、パフォーマンス）を評価する。
- 人間承認と別PRによる設定変更を強制する。
- warning→error の段階導入とロールバックを実装する。
- 学習から品質ゲート設定への書込を拒否する。

## Capabilities

### New Capabilities

### Modified Capabilities

- `quality-feedback`: 学習型品質ルールの候補生成、評価、承認境界、段階導入を追加する。

## Impact

- `src/quality/learned-rules/`
- `biome.json` 等の設定変更は人間承認の別操作。
- P0の診断正規化とP1のLearningBenchに依存する。
