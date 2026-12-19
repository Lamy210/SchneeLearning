## 1. アダプター骨格

- [x] 1.1 `ClientAdapter` と8インターフェースを実装する。
- [x] 1.2 適合テストスイートを通過させる。
- [x] 1.3 Codexのバージョン・能力検出と互換マトリクスを実装する。

## 2. 公式統合点の調査と実装

- [x] 2.1 Codexの公式機能（AGENTS.md、Skills、Plugin/Hook）の現行仕様を確認し記録する。
- [x] 2.2 文書化されたイベントのみを収集する。
- [x] 2.3 未知イベントの無視と記録を実装する。
- [x] 2.4 内部形式への依存がないことをレビューする。

## 3. SkillsとMCP

- [x] 3.1 Activeのみをマニフェスト付きでエクスポートする。
- [x] 3.2 既存Skillを上書きしない。
- [x] 3.3 MCPサーバー登録を実装・文書化する（`schnee connect codex-mcp`、既存設定は不変更）。

## 4. セキュリティと検証

- [x] 4.1 認証情報アクセスの静的検査。
- [x] 4.2 フィクスチャによるE2Eテスト（`tests/fixtures/codex/hooks.json`、イベント→候補→承認→検索→Skillエクスポート）。
- [x] 4.3 `openspec validate integrate-codex --strict`。
