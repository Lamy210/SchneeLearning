## 1. ツールチェーンと設定

- [x] 1.1 `package.json` を作成（`engines.node >= 24`、`packageManager`（Bun）、スクリプト: `check`, `typecheck`, `lint`, `format`, `test:unit`, `test:integration`, `test:e2e`, `build`, `check:arch`, `validate:changed`, `openspec:validate:changed`）。
- [x] 1.2 `tsconfig.json` を作成（strict、`noUncheckedIndexedAccess`、`exactOptionalPropertyTypes`、`noImplicitOverride`、`moduleResolution: bundler`、ESM）。
- [x] 1.3 `biome.json` を作成（formatter + linter、unsafe修正は既定無効、Markdown/JSONを含む）。
- [x] 1.4 `.gitignore` を作成（`.schnee/local/`、coverage、ビルド出力、OSファイル）。
- [x] 1.5 パッケージ構成（`bin`, `exports`, `files`）を定義し、`npm pack --dry-run` で内容を確認する。

## 2. フックとゲート

- [x] 2.1 `.lefthook.yml` を作成（pre-commit: ステージ済みBiome、secretlint、スキーマ、変更分OpenSpec / pre-push: 型検査、ユニット、ビルド、アーキテクチャ、OpenSpec全体）。
- [ ] 2.2 既存フック検出器を実装し、確認なしに `.git/hooks/*` やHuskyを上書きしない。
- [x] 2.3 `--no-verify` の方針とPR証跡要件を文書化する。

## 3. テストとアーキテクチャ

- [x] 3.1 `vitest.config.ts` を作成（`unit`, `integration`, `e2e` プロジェクト、決定的シード）。
- [x] 3.2 `.dependency-cruiser.cjs` を作成（循環禁止、sharedは依存なし、learning/retrieval/skillはconnect/cliをimportしない、claude-codeとopencodeアダプターは相互依存しない）。
- [ ] 3.3 各ルールが強制されることを示す失敗フィクスチャテストを追加する。
- [ ] 3.4 プロパティベーステスト（fast-check候補）とモデルベーステストの基盤を追加する。
- [ ] 3.5 パーサーのファジングターゲットと回帰フィクスチャを追加する。
- [ ] 3.6 ミューテーションテストの設定と閾値を追加する（ナイトリー/手動）。

## 4. セキュリティと証跡

- [x] 4.1 secretlint設定とダミー秘密のフィクスチャテストを追加する。
- [x] 4.2 `schnee verify --attest` と `schnee verify --check <attestation>` を実装し、`VerificationAttestation`（`docs/specifications/data-contracts.md` 第14節）を環境・ツール版・チェック・SHA束縛付きで生成・独立照合する。
- [x] 4.3 `schnee doctor` に Node版、Git、SQLite/FTS5、フック、OpenSpecの確認を追加する。
- [x] 4.4 Worktree向けに `.schnee/local/` 分離のドキュメントを書く。
- [ ] 4.5 install/uninstall を可逆に実装し、クライアント設定を無断変更しないことをテストする。
- [x] 4.6 `schnee doctor` の検査項目（Node、Git、FTS5、フック、OpenSpec）を実装する。

## 5. ドキュメントと検証

- [x] 5.1 `README.md` にセットアップ、ローカル検証、バイパス方針を追記する。
- [x] 5.2 `openspec validate establish-project-foundation --strict` を実行する。
- [ ] 5.3 ローカル検証全体を実行し、実装コミットの証跡を記録する。

## 6. 初期化

- [x] 6.1 `schnee init` を実装する（既定設定の生成、`.schnee/local/`、DB作成、初期マイグレーション）。
- [ ] 6.2 クライアント設定・フックの導入はプレビューと同意を必須にする。
- [ ] 6.3 `schnee init` 後のゼロ設定でイベント収集と検索が動く統合テストを追加する。
