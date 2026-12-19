## 1. アダプター骨格

- [ ] 1.1 `ClientAdapter` と8インターフェースを実装する。
- [x] 1.2 適合テストスイートを通過させる。
- [x] 1.3 V1/V2 のバージョン検出と互換マトリクスを実装する。

## 2. フックとイベント

- [x] 2.1 `chat.message`、`tool.execute.after`、`event`、`experimental.session.compacting` のマッピングを実装する。
- [ ] 2.2 session.created/idle/compacted/error、file.edited、permission.asked/replied の変換を実装する。
- [ ] 2.3 フィクスチャによるゴールデンテストを追加する。
- [x] 2.4 未知イベント・未知フックの無視と記録を実装する。

## 3. Plugin構成

- [ ] 3.1 `.opencode/plugins/` または設定配列で導入できるPluginパッケージを作成する。
- [ ] 3.2 `opencode.json(c)` の変更はプレビューと同意を伴う。
- [ ] 3.3 権限設定（`skill` を含む）を無断変更しない。
- [x] 3.4 ハンドラの非ブロッキング・例外隔離を検証する。

## 4. SkillsとMCP

- [ ] 4.1 Activeのみを `.opencode/skills` へマニフェスト付きでエクスポートする。
- [x] 4.2 MCPサーバー登録の手順を実装・文書化する（`schnee connect opencode-mcp`、プレビューと同意、既存設定は不変更）。
- [x] 4.3 承認系ツールを無認可で公開しない。

## 5. セッション取込

- [ ] 5.1 公式エクスポート手段の有無を確認する。
- [ ] 5.2 公式手段がある場合のみ取込を実装する。
- [ ] 5.3 セッションDBを変更しないテストを追加する。

## 6. セキュリティと検証

- [ ] 6.1 認証情報アクセスの静的検査。
- [ ] 6.2 機密情報が出力・ログに現れないテスト。
- [ ] 6.3 イベント再生によるE2Eテスト。
- [x] 6.4 `openspec validate integrate-opencode --strict`。
