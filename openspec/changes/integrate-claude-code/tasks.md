## 1. アダプター骨格

- [ ] 1.1 `ClientAdapter` と8インターフェースを実装する。
- [ ] 1.2 適合テストスイートを通過させる。
- [ ] 1.3 バージョン検出と互換マトリクスを実装する。

## 2. Hookマッピング

- [x] 2.1 SessionStart/UserPromptSubmit/PostToolUse/PostToolUseFailure/Stop/PreCompact/PostCompact/SessionEnd/SubagentStop のマッピングを実装する。
- [x] 2.2 フィクスチャ入力からのイベント生成ゴールデンテストを追加する（`tests/fixtures/claude-code/hooks.json`）。
- [x] 2.3 未知イベントの無視と警告を実装する。

## 3. Plugin構成

- [ ] 3.1 `hooks/hooks.json` を含むPlugin構成を作成する。
- [ ] 3.2 既存フックとの重複検出と確認フローを実装する。
- [ ] 3.3 インストール時の変更プレビューと同意を実装する。
- [ ] 3.4 フックのタイムアウト（2秒）と非ブロッキング動作を検証する。

## 4. SkillsとMCP

- [ ] 4.1 Activeのみを `.claude/skills` へマニフェスト付きでエクスポートする。
- [x] 4.2 MCPサーバー設定の登録手順を実装・文書化する（`schnee connect claude-mcp`、プレビューと同意、既存設定は不変更）。
- [x] 4.3 承認系MCPツールを無認可で公開しない。

## 5. セキュリティと検証

- [ ] 5.1 認証情報アクセスの静的検査。
- [ ] 5.2 機密情報がフック出力・ログに現れないテスト。
- [ ] 5.3 イベント再生によるE2Eテスト。
- [x] 5.4 `openspec validate integrate-claude-code --strict`。
