# SchneeLearning — エージェント向け開発ルール

本ファイルは **全コーディングエージェント共通** の正本です。Claude Code / Cursor / OpenCode などツール固有の設定（`CLAUDE.md` 等）は、ここを参照する薄いラッパに留めてください。

## ミッションと境界

- SchneeLearning は **Local First** の学習基盤（Git + SQLite）。外部 LLM は任意。
- **製品方針・正式仕様**は `docs/` と `openspec/` が正本。無断で方針を変えない。
- 実装は TypeScript（strict）。実行時は **Node.js 24 LTS**、開発パッケージ管理は **Bun**（`packageManager` 固定）。

## セキュリティ不変条件（必読）

次を破る変更はマージ不可です。

- 未承認 Skill の自動有効化禁止
- 失効済み知識の検索・適用禁止
- スコープ外知識の取得禁止
- 学習内容を実行権限とみなさない
- 高リスク操作の承認迂回禁止・自己承認禁止
- 認証情報・秘密の保存・共有・ログ出力禁止
- 外部 LLM への無条件データ送信禁止
- 不明な状態では **安全側** に倒す

詳細: `docs/architecture/security-boundaries.md`、`docs/specifications/quality-gates.md`

## リポジトリの入口

| 用途             | パス                           |
| ---------------- | ------------------------------ |
| 索引             | `docs/README.md`               |
| 要件             | `docs/product-requirements.md` |
| ロードマップ     | `docs/roadmap.md`              |
| ADR              | `docs/adr/`                    |
| 仕様             | `docs/specifications/`         |
| OpenSpec Changes | `openspec/changes/`            |
| アーキテクチャ   | `docs/architecture/`           |

OpenSpec は **既存 Change を消さず**、`openspec validate --all --strict` を維持する。

## 開発環境

```sh
# 推奨: mise で Node / Bun を揃える（`mise.toml`）
mise install
bun install --frozen-lockfile
bun run build
bun run check          # typecheck + biome + tests + arch
bun run openspec:validate
node tools/spec/check-specs.mjs && node tools/spec/check-ids.mjs
```

- `lefthook install` は **既存フックを確認してから** 手動実行（無断上書き禁止）。
- ローカル状態は `.schnee/local/`（Git 追跡外）。Worktree ごとに分離する。
- CLI: `node dist/cli/index.js`（`init` / `doctor` / `verify` / `sync` / `worker` / `hooks` / `mcp`）。

## 品質ゲート

マージ前に最低限:

1. `bun run check`
2. `bun run openspec:validate`
3. 変更が仕様に触れる場合は対応する OpenSpec Change のタスク・受入条件を満たす
4. **独立レビュー**（実装者と別コンテキスト）を記録する

テストの skip、lint 無効化、型の弱体化でゲートを通さない。

## アーキテクチャ境界

- `dependency-cruiser` 設定（`.dependency-cruiser.cjs`）を尊重する。
- `learning` / `retrieval` / `skill` は `connect` / `cli` に依存しない。
- Claude Code と OpenCode アダプターは相互依存しない。

## Git / PR / 並列作業

- `main` から機能ブランチ（例: `cursor/<topic>-<suffix>`）。
- 他エージェントの未コミット変更を触らない。並列時は **git worktree** + `.schnee/local/` 分離。
- PR には目的、対象 OpenSpec、テスト結果、検証コミット SHA、レビュー結果を記載する。

## AI コンテキストの除外

次をエージェントコンテキストに入れない（`.cursorignore` 参照）:

- `.schnee/local/`（DB・検証証跡・学習履歴）
- 秘密・トークン・個人セッション
- 大容量生成物（`node_modules/`, `dist/`, `coverage/`）

## 言語

- ユーザー向け文書・コミット: 日本語と英語のいずれか、または両方（既存ファイルの言語に合わせる）。
- コード・識別子: 英語。
