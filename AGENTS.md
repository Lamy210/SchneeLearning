# SchneeLearning — エージェント向け開発ルール

本ファイルは **全コーディングエージェント共通** の正本です。Claude Code / Cursor / OpenCode などツール固有の設定（`CLAUDE.md`、`.cursor/rules/` 等）は **ここへリンクするだけ** にし、矛盾する二重定義をしないでください。

## 製品の目的

AI コーディングエージェントの作業・失敗・指摘・レビューから **検証可能な知識と Skill** を生成し、Git（正本）と SQLite（ローカル索引・イベント）で蓄積・検索・監査する Local First の学習基盤。Claude Code と OpenCode を **同等のファーストクラス** クライアントとして扱う。

## アーキテクチャと依存関係

- **Git**: `.schnee/knowledge|skills|policies|governance/` が承認済み状態の正本。
- **SQLite**: イベント、ジョブキュー、検索索引（再構築可能）。
- **学習エンジン**（`src/learning/`）はクライアント非依存。アダプター（`src/connect/`）は契約（`establish-universal-client-contract`）に従う。
- 層境界は `.dependency-cruiser.cjs` で強制（`learning` / `retrieval` / `skill` → `connect` / `cli` 禁止）。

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
- CLI（`bun run build` 後）: `node dist/cli/index.js` — `init`, `doctor`, `verify`, `sync`, `worker`, `hooks`, `mcp`, `memory commit`, `gov status`, `gov watermark advance`, `eval`（P0-mini RecallBench）。
- バージョン: `mise.toml`（Node 24.11.1 / Bun 1.4.2）を正とし、無断で上げ下げしない。

## OpenSpec に基づく開発フロー

1. `docs/roadmap.md` と依存関係で Change を選ぶ（P0 優先）。
2. `openspec/changes/<change>/` の proposal・tasks・specs を読む。
3. 実装 + テスト + `openspec validate --all --strict`。
4. tasks.md は **実装・テスト・PR の証拠がある項目だけ** `[x]` にする。
5. ADR（`docs/adr/`）と矛盾する場合は ADR または OpenSpec を先に直す。

`openspec/config.yaml` にプロジェクトコンテキストを記載済み。

## ADR と技術的意思決定

新しい横断的決定は `docs/adr/` に追加（既存番号を飛ばさない）。実装が ADR と食い違う場合、暗黙に実装側へ合わせない。

## コーディング規約

- TypeScript **strict**、Biome で format/lint。
- 識別子・公開 API は英語。ユーザー向けログ・PR・仕様は日本語または英語（ファイルの慣習に合わせる）。
- 過度な抽象化・無関係なリファクタを PR に含めない。

## テスト戦略

- **Unit**: 純粋ロジック（`vitest --project unit`）。
- **Integration**: SQLite / Git / フック（`vitest --project integration`）。
- **E2E**: クライアント Plugin / 実 CLI ループ（P0 受入; 未達項目は OpenSpec を参照）。
- ゲート不合格の解消に skip・lint 無効化・型緩和・過剰モックを使わない。

## 品質ゲート

マージ前に最低限:

1. `bun run check`（typecheck + biome + 全 vitest + arch）
2. `bun run openspec:validate`
3. 仕様変更時: `bun run check:spec`（`tools/spec/`）
4. 任意の証跡: `node dist/cli/index.js verify --attest`
5. 対象 OpenSpec Change の受入条件
6. **独立レビュー**（実装者以外。Bugbot / security-review / 別エージェント）を PR に記録

テストの skip、lint 無効化、型の弱体化でゲートを通さない。

## アーキテクチャ境界

- `dependency-cruiser` 設定（`.dependency-cruiser.cjs`）を尊重する。
- `learning` / `retrieval` / `skill` は `connect` / `cli` に依存しない。
- Claude Code と OpenCode アダプターは相互依存しない。

## Git Worktree と PR

- `main` を fetch してからブランチ（例: `cursor/<topic>-f398`）。
- 並列エージェント: **git worktree** + ブランチ分離。`.schnee/local/` を worktree 間で共有しない。
- ステージは変更ファイルのみ（`git add -A` 禁止）。`git reset --hard` / force push 禁止（明示指示時のみ）。
- 他エージェントのブランチ・PR を無断修正しない。コンフリクトは意図を読んで解消する。

### PR に含めるもの

開発目的、OpenSpec Change / 要件 ID、設計判断、テスト結果、`verify --attest` の SHA、セキュリティ影響、既知の制約、ロールバック、残タスク、独立レビュー結果。

### マージ条件

必須 CI / ローカルゲート合格、重大な未解決レビューなし、マージ権限がある場合のみ。自レビューのみで完了としない。

## 作業継続・引き継ぎ

- ブロック時は PR をレビュー待ちにし、依存のない P0 タスクを継続する。
- 引き継ぎ: ブランチ名、OpenSpec タスク、未コミット有無、次のコマンド、`main` の直近 SHA を残す。
- Paperclip 等がなければ GitHub Issue / PR をタスクボードとする。

## 禁止事項

- 未承認 Skill の自動ロード、承認の偽装、品質ゲート無効化、秘密のコミット、OpenSpec Change の無断削除、有料サービスの無断契約、グローバル環境の無断変更、他エージェント作業の上書き。

## Cursor / Claude Code / OpenCode

- **Cursor**: `.cursor/rules/` は補足のみ。MCP は製品の `schnee mcp` と別（製品連携の P0 拡大は OpenSpec で提案してから）。
- **Claude Code**: `integrate-claude-code`（Plugin / Hook）。
- **OpenCode**: `integrate-opencode`（`src/connect/opencode/adapter.ts`）。

## AI コンテキストの除外

次をエージェントコンテキストに入れない（`.cursorignore` 参照）:

- `.schnee/local/`（DB・検証証跡・学習履歴）
- 秘密・トークン・個人セッション
- 大容量生成物（`node_modules/`, `dist/`, `coverage/`）

## 言語

- ユーザー向け文書・コミット: 日本語と英語のいずれか、または両方（既存ファイルの言語に合わせる）。
- コード・識別子: 英語。
