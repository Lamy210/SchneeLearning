# SchneeLearning

[English](#english) | 日本語

**AIエージェントの経験を、検証された再利用可能な知識とSkillへ変え、エージェントをまたいで育てる学習基盤。**

SchneeLearning は、Claude Code・OpenCode などのコーディングエージェントの作業（プロンプト、指摘、レビュー、ツール結果、テスト、Git）から学習し、人間が監査できる形で知識とSkillを蓄積する、Local First の OSS です。単なるメモリーではなく、候補生成 → 検証 → 承認 → 検索・適用 → 効果測定 → 改善・失効 のライフサイクルを扱います。

## 現在の状態

**仕様策定フェーズ。実装はまだ提供していません。** 仕様群は `docs/` と `openspec/` にあります。

- ビジョン・製品要件: [`docs/vision.md`](docs/vision.md), [`docs/product-requirements.md`](docs/product-requirements.md)
- アーキテクチャ: [`docs/architecture/`](docs/architecture/)
- 仕様: [`docs/specifications/`](docs/specifications/)
- 評価: [`docs/evaluation/`](docs/evaluation/)
- ADR: [`docs/adr/`](docs/adr/)
- ロードマップ: [`docs/roadmap.md`](docs/roadmap.md)
- OpenSpec: [`openspec/`](openspec/)
- 文書索引: [`docs/README.md`](docs/README.md)

## 設計原則（要約）

- **Local First**: Git と SQLite だけで基本機能が動作。外部LLMは任意。
- **クライアント中立**: Claude Code と OpenCode を同等のファーストクラスとして扱う。
- **承認と実行権限の分離**: 学習した知識が自動的に危険な操作権限にならない。
- **リスクベース承認**: 低リスクは自動、高リスクは人間承認。
- **日本語と英語**: 原文を保持し、日英検索に対応。
- **監査可能性**: 承認・失効・変更履歴を Git で追跡できる。
- **Agent Skills / MCP 互換**: 標準を尊重し、独自メタデータは分離する。


## 開発 / Development

```sh
bun install
bun run check        # typecheck + Biome + tests + architecture
bun run build
node dist/cli/index.js --help
node dist/cli/index.js init
node dist/cli/index.js doctor
node dist/cli/index.js verify --attest
node tools/spec/check-specs.mjs && node tools/spec/check-ids.mjs
openspec validate --all --strict
```

Node.js 24 LTS is the supported runtime; Bun is used for development. The CLI currently provides `init`, `doctor`, and `verify` on top of the local SQLite store.

## ライセンス

MIT（[`LICENSE`](LICENSE)）。

---

## English

**A learning substrate that turns AI agent experience into verified, reusable knowledge and skills across agents.**

SchneeLearning learns from coding-agent work (prompts, feedback, reviews, tool results, tests, Git) in Claude Code, OpenCode and other agents, and accumulates knowledge and skills in a human-auditable form. It is local-first and open source: approved knowledge lives in Git, local state in SQLite, and external LLMs are optional.

### Status

**Specification phase. No implementation is available yet.** The specification set lives in `docs/` and `openspec/`. Start with [`docs/README.md`](docs/README.md).

### Principles (summary)

- Local-first: Git + SQLite are sufficient; external LLMs are optional.
- Client-neutral: Claude Code and OpenCode are equal first-class clients.
- Approval is separate from execution capability.
- Risk-based approval: automatic for low risk, human for high risk.
- Bilingual Japanese/English retrieval that preserves the original text.
- Auditable approvals, revocations, and history via Git.
- Agent Skills and MCP compatible, with proprietary metadata kept separate.

### License

MIT (see [`LICENSE`](LICENSE)).
