## Why

Claude CodeとOpenCodeを同等に扱うには、クライアント固有コードと共通学習コアの間に安定した契約が必要。契約を先に定義しないと、後続の両統合が別々の実装になる。確定方針2・9・10に基づく。

## What Changes

- `ClientAdapter`, `EventCollector`, `SessionAdapter`, `SkillAdapter`, `ContextProvider`, `FeedbackProvider`, `CapabilityDiscovery`, `ModelProvider` の共通契約を定義する。
- ケイパビリティ検出と縮退動作（未知バージョン・未対応機能）を定義する。
- クライアント認証情報を読まないこと、フックを短命にすることを契約に含める。
- クライアント固有イベントを共通 `LearningEvent` へ正規化する責務を定義する。

## Capabilities

### New Capabilities

- `client-adapters`: クライアント非依存の契約、能力検出、縮退、正規化。

### Modified Capabilities

## Impact

- `integrate-claude-code` / `integrate-opencode` が本契約を実装する。
- `src/connect/contract/` と各アダプターの境界。
- クライアントのバージョン変更時の影響を局所化する。
