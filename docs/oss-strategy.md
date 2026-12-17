# OSS提供戦略

| 項目 | 値 |
| --- | --- |
| Status | Proposed |
| Version | 0.1 |
| Date | 2026-12-18 |
| Related | `docs/product-requirements.md` §4.10, `docs/roadmap.md`, ADR-0027 |

## 1. 方針

独立した汎用OSS（MIT）として提供し、特定のクライアント・ベンダー・Schnee関連サービスに依存しない。導入は最小構成で安全に動き、高度な機能は明示的に有効化する。

## 2. 配布チャネル

| チャネル | 内容 | フェーズ |
| --- | --- | --- |
| npm CLI | `schneelearning` パッケージ、`schnee` バイナリ | P0 |
| Claude Code Plugin | Hooks、Skillsエクスポート、MCP登録 | P0 |
| OpenCode Plugin | Plugin hooks、Skills、MCP | P0 |
| MCP Server | stdio。検索・知識参照 | P0 |
| Agent Skills エクスポート | 標準 `SKILL.md`（Activeのみ） | P0 |
| SDK | TypeScript API（将来） | P1 |
| Codex / Paperclip 連携 | 追加アダプター | P2 |

## 3. 設定と運用

- `schnee.config.json`（リポジトリ）とユーザー設定。Zodで検証し、不明値は安全側に倒す。
- ゼロ設定の既定: ローカルのみ、外部LLM無効、共有無効、Embedding無効。
- `schnee doctor`: Node、Git、SQLite/FTS5、フック、OpenSpec、クライアント、DB整合性を診断。
- `schnee init` / `uninstall`: 既存の設定・フックを検出し、プレビューと同意の後にのみ変更。可逆。
- マイグレーション: `schema_migrations` と `schemaVersion`。破壊的変更はバックアップ必須。
- バージョニング: SemVer。仕様とCLIは `docs/` と `openspec/` で管理。

## 4. ドキュメント

- `README.md`（日英）、`docs/README.md`（索引）、`docs/glossary.md`。
- `CONTRIBUTING.md`、`SECURITY.md`、`LICENSE`（MIT）。
- 日本語と英語の仕様。原文を保持し、翻訳は派生として扱う。
- 開発者向け拡張ガイド（アダプター、評価、スキーマ）はP1。

## 5. リリースプロセス

1. OpenSpec Changeを実装し、`openspec validate --all --strict`。
2. ローカル検証（Biome、型、テスト、境界、機密、アーキテクチャ）と証跡。
3. RecallBench/LearningBench のsmoke、セキュリティ評価。
4. 独立レビュー。Critical/High未解決なら停止。
5. CHANGELOG、バージョン、npm provenance 付き公開（可能な場合）。
6. タグとリリースノート。破壊的変更は移行ガイド。

## 6. コミュニティ

- Issue/PRテンプレート、行動規範（必要時）、セキュリティ報告の非公開経路。
- 「良い第一号Issue」: ドキュメント、日英訳、評価ケース、アダプター。
- 外部OSSのコードを内包しない方針を明記する。

## 7. 成功指標

- インストールから初回検索までの時間（目標5分以内）。
- P0-mini の合格率。
- コントリビューター数・Issue応答。
- 誤学習・権限違反の報告件数（ゼロを目指す）。
