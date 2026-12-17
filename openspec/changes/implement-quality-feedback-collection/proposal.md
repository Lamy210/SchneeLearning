## Why

Biome、Lefthook、TypeScript、Vitest、CI、レビューの診断は、再発する失敗の宝庫だが、そのままでは学習に使えない。共通形式へ正規化し、学習価値で分類し、再検証してから学習エンジンへ渡す必要がある。確定方針5・13・14に基づく。

## What Changes

- 診断ソース（Biome、tsc、Vitest、build、CI、review、hook、client）の収集を実装する。
- `DiagnosticEnvelope` への正規化（fingerprint、範囲、修正、再検証、発生回数、再発状態）を実装する。
- 同一診断の集約と再発追跡を実装する。
- 学習価値による分類（format-only、mechanical-lint、semantic-lint、type-error、test-failure、build-failure、review、security、flaky）を実装する。
- 分類に応じた候補種別（Lesson、Skill、Regression Test Candidate、Quality Rule Candidate）を学習エンジンへ渡す。
- 品質設定（biome.json、lefthook、tsconfig、vitest）への書込を禁止する承認境界を実装する。

## Capabilities

### New Capabilities

- `quality-feedback`: 診断の正規化、分類、再発追跡、学習連携、品質設定の承認境界。

### Modified Capabilities

## Impact

- `src/quality/`
- `implement-episode-learning` が候補生成を利用する。
- 設定ファイル変更は別PR・人間承認。
