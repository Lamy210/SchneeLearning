# Contributing

SchneeLearning への貢献を歓迎します。仕様策定フェーズのため、文書・OpenSpec・評価設計の貢献が中心です。

## Prerequisites

- Node.js 24 LTS（配布・検証の基準）
- Bun（開発スクリプト用、任意）
- Git
- OpenSpec CLI（`@fission-ai/openspec`）

## Setup

```sh
bun install            # package.json 実装後
bun run build && node dist/cli/index.js hooks preflight
node dist/cli/index.js hooks install   # 既存フックがある場合は停止（QG-103）
openspec validate --all --strict
node tools/spec/check-specs.mjs
node tools/spec/check-ids.mjs
```

## Spec-first workflow

1. 既存の `openspec/specs/` と `openspec/changes/` を確認する。
2. 新しい変更は `openspec new change <name>` で作成する。
3. `proposal.md` → `design.md`（必要時）/ `specs/<capability>/spec.md` → `tasks.md` を書く。
4. `openspec validate <change> --strict` を通す。
5. 実装後は `openspec archive <change>` で統合する（依存順）。

## Quality gates

- `node tools/spec/check-specs.mjs`（リンク、フェンス、ADR索引、Requirement→Scenario）
- `node tools/spec/check-ids.mjs`（ID名前空間と意味衝突）
- `openspec validate --all --strict`
- 実装フェーズでは Biome、`tsc --noEmit`、Vitest、dependency-cruiser、secretlint

## Commit and PR

- 意味のある単位でコミットする。生成ツールの署名や無関係なファイルを含めない。
- 他のエージェントや開発者の変更を無断で stage・commit しない（パス限定コミット）。
- PR には目的、変更、検証結果、未決事項を書く。
- 仕様・ADR・OpenSpec を変更した場合は、対応関係（`docs/traceability.md`）も更新する。
- 保護ブランチへの強制 push や無断マージをしない。

## Language

- 仕様・ADR は日本語を基本とし、技術識別子は英語のままでよい。
- `SKILL.md` の標準フィールドは英語（Agent Skills標準）。
- コード・コメント・テスト名は英語を基本とする。
- README／利用者向けドキュメントは日英を維持する。

## Privacy and safety

- 実在の認証情報・顧客データをコミットしない。
- 学習データや評価データは匿名化する。
- 外部OSSのコードを内包・フォーク・移植しない（方針は `docs/research/oss-evaluation.md`）。汎用ライブラリと標準仕様は利用してよい。
- セキュリティ問題は `SECURITY.md` の手順に従い、公開Issueに書かない。

## License

貢献は MIT ライセンス（`LICENSE`）の下で提供されるものとします。
