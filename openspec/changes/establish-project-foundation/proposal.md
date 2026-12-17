## Why

SchneeLearningはゼロからのスタートであり、製品コードより先に、ローカルで再現可能な品質保証（Biome、Lefthook、型検査、テスト、境界検査、機密検査、OpenSpec検証、検証証跡）を確立する必要がある。確定方針13・14に従い、CIが使えない環境でも品質を保つ。

## What Changes

- TypeScript strict の開発基盤と Node.js 24 LTS / Bun の役割分担を定義する。
- Biome による format/lint（unsafe自動修正は既定禁止）を導入する。
- Lefthook による pre-commit / pre-push ゲートを導入し、既存Gitフックを上書きしない。
- Vitest の unit / integration / e2e 分離を定義する。
- dependency-cruiser によるアーキテクチャ境界検査を導入する。
- 機密情報検査（secretlint 第一候補）と依存関係監査を導入する。
- `schnee verify --attest` によるコミットSHA紐づきのローカル検証証跡を定義する。
- Worktree・部分ステージング・並列エージェント環境での安全規則を定義する。
- OpenSpec strict 検証をゲートに含める。
- npm配布物の骨格（bin、exports、install/uninstall、Doctor）を定義する。

## Capabilities

### New Capabilities

- `quality-gates`: フォーマット、Lint、型検査、テスト、境界、機密、OpenSpec、検証証跡、Worktree安全のローカル品質保証。

### Modified Capabilities

## Impact

- 新規: `package.json`, `tsconfig.json`, `biome.json`, `.lefthook.yml`, `vitest.config.ts`, `.dependency-cruiser.cjs`, `.gitignore`
- 開発者: `bun install && lefthook install` の手順が増える。
- 既存フックがあるリポジトリでは統合確認が必要。
- 製品ドメイン機能の実装は含まないが、検証CLI（`schnee verify` / `schnee doctor`）とパッケージング骨格は含む。
