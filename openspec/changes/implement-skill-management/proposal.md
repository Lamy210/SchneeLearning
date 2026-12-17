## Why

Skillはエージェントが実行する知識であり、誤りや悪意があると直接的な被害になる。Agent Skills標準との互換を保ちつつ、状態機械・承認束縛・検疫・実行権限の分離を持つレジストリが必要。確定方針10とセキュリティ要件に基づく。

## What Changes

- `.schnee/skills/<id>/` に `SKILL.md`（標準）+ `schnee.skill.json`（独自）を置くレジストリを実装する。
- 12状態（Captured, Candidate, Validating, PendingReview, PendingApproval, Active, Quarantined, Superseded, Deprecated, Revoked, Rejected, Archived）の遷移表と不変条件を実装する。
- CAS（statusVersion）による同時更新制御、承認と内容ハッシュの束縛を実装する。
- 外部Skillの検疫・静的検査・ピン留めを実装する。
- ActiveのみをクライアントのSkillsディレクトリへエクスポートする（マニフェスト付き）。
- 依存・重複・矛盾の検出、利用履歴を実装する。
- 実行権限を承認と分離して管理する。

## Capabilities

### New Capabilities

- `skills`: Skillレジストリ、ライフサイクル、ガバナンス、エクスポート、外部Skill取込。

### Modified Capabilities

## Impact

- `src/skill/`
- `integrate-claude-code` / `integrate-opencode` がエクスポートを使う。
- 実行権限はサンドボックス（未実装時は実行禁止）と連動する。
