# 競合分析

| 項目 | 値 |
| --- | --- |
| Status | Accepted（調査記録） |
| 確認日 | 2026-12-17 |
| 方法 | GitHub API（リポジトリメタデータ・README・最新コミットSHA）、公式サイト/ドキュメント、repo-lessonsは実コードをクローンして精査 |
| 注意 | スター数・最終pushは確認日時点のスナップショット。機能は変更されうる。記載のない項目は「未確認」である。 |

## 0. サマリー

| 製品 | 種別 | ライセンス | スター | 最新コミット（確認日） |
| --- | --- | --- | --- | --- |
| rentin0/repo-lessons | Git管理の教訓 + プロンプト検索 | MIT | 2 | `d6444af` (2026-11-21) |
| ECNU-ICALK/AutoSkill | 経験からのSkill抽出・自己進化 | MIT | 587 | `94c47ca488d4ba4117d20272e66d49b9877e68cf` (確認日) |
| thedotmack/claude-mem | エージェント記憶プラグイン | Apache-2.0 | 123,199 | `439263f` (2026-12-17) |
| mem0ai/mem0 | メモリー層 | Apache-2.0 | 70,620 | `01e7109` (2026-12-16) |
| letta-ai/letta | ステートフルエージェント基盤 | Apache-2.0 | 25,755 | `8816d3a` (2026-10-18) |
| getzep/graphiti | 時間的知識グラフ | Apache-2.0 | 33,632 | `7a8efd5` (2026-12-16) |
| getzep/zep | 文脈グラフ/メモリー | Apache-2.0 | 5,049 | `5e9f35d` (2026-12-04) |
| NousResearch/hermes-agent | 自己改善エージェント | NOASSERTION（READMEはMITバッジ） | 273,754 | `35ee9b9` (2026-12-17) |
| obra/superpowers | Skillベース開発手法 | MIT | 339,470 | `522986d` (2026-12-16) |
| anthropics/skills | Agent Skills実装例 | GitHubメタデータ上は none（README: 多くはApache-2.0） | 208,922 | `c82f95b` (2026-12-04) |
| modelcontextprotocol/typescript-sdk | MCP公式TS SDK | NOASSERTION | 13,934 | `28a0ca7` (2026-12-17) |
| anomalyco/opencode（旧sst/opencode） | オープンソース・コーディングエージェント | MIT | 233,739 | `63c4a2d` (2026-12-17) |
| Fission-AI/OpenSpec | 仕様駆動開発 | MIT | 77,283 | `3a36996` (2026-12-16) |
| agentskills.io | Agent Skills標準 | 標準仕様（リポジトリは未確認） | - | - |
| modelcontextprotocol.io | MCP仕様 | オープン仕様（ライセンス詳細未確認） | - | - |
| Claude Code | コーディングエージェント | プロプライエタリ（未確認） | - | - |

> スター数は人気の指標であり、品質・安全性の指標ではない。評価は `docs/research/oss-evaluation.md`。
>
> 「適用可能性」等の評価は、確認した事実から導いた**推論**であり、各製品の公式見解ではない。

## 1. rentin0/repo-lessons（最重要調査対象）

- URL: https://github.com/rentin0/repo-lessons
- 確認: `d6444afae254cf8e3f05e13f180c79851c945004`（2026-11-21, "Configure prompt search threshold and limit (#2)"）をクローンし、全ファイル（約1,139行）を確認。
- ライセンス: MIT。README: "Early release"。

| 観点 | 確認した事実 |
| --- | --- |
| 目的 | Gitにプロジェクトの教訓を置き、プロンプト送信時に関連する教訓をCodex/Claude Codeへ注入する。 |
| アーキテクチャ | クライアントPlugin（Claude Code/Codex）+ CLI（`cli.ts`）+ ローカルSQLiteインデックス。フックは `UserPromptSubmit`（timeout 5秒）。 |
| 保存形式 | 教訓は `JSON` 1件1ファイル。`.agents/lessons/records/YYYY/MM/DD_<id24>.json`。`version/date/rule/tags/supersedes`。旧 `.agents/lessons.md` も読める。 |
| 同一性 | `id = sha256(canonical JSON)`。内容が同じなら同じファイル。レコードは不変で、編集を検出するとエラー。置換は `supersedes` で行う。 |
| 書込 | 一時ファイル + hard link で原子的に公開。同時追加は冪等。 |
| 検索 | SQLite `node:sqlite`。FTS5 `tokenize='trigram'`。NFKC+lowercase。トークンは空白分割、3文字以上はMATCH（AND）、2文字以下は `instr`。`bm25()` と日付で順位付け。 |
| ベクトル検索 | 任意。`vec1` SQLite拡張を固定リビジョン（`a27bcfe...`）からローカルビルド（sha256検証、Cコンパイラ+curl）。Feature Hashing（1024次元、word + char 2-3gram、TF-IDF重み、符号付き）。 |
| 融合 | keyword重み2、vector重み1で `w/(60+rank)` のRRF様式。候補は `max(limit*3, 24)`（上限100）。 |
| 学習タイミング | なし（自動学習しない）。CLIで人間が教訓を追加する。 |
| Skill生成 | なし。教訓はテキスト。 |
| 指摘・失敗の扱い | 「教訓」として手動記録。自動抽出は未確認（コード上なし）。 |
| 承認 | GitのPRレビュー（チーム運用）。自動承認なし。 |
| 重複排除 | 内容ハッシュによる完全一致。近似重複は未確認（コード上なし）。 |
| 更新・失効 | `supersedes` 連鎖。削除ではなく置換。 |
| セッション管理 | なし。 |
| マルチエージェント | Claude Code と Codex のプラグイン。他クライアントは未確認。 |
| 多言語 | 日本語READMEあり。trigramにより日本語部分一致が可能。意味的日英横断はなし。 |
| メンテ状況 | 2スター、最終push 2026-11-21、早期リリース。個人プロジェクト規模。 |
| セキュリティ制約 | ローカル検索のみ。Embeddingなしではネットワーク不要。vec1ビルドは固定URL+sha256。フックは短時間。 |
| 運用コスト | 低（Node 24、Git、SQLiteのみ。ベクトルは任意ビルド）。 |
| 適用可能性 | 高い: Git不変レコード、内容ハッシュID、supersedes、使い捨てSQLite索引、trigram + 短語補完、RRF、フックの短命化。低い: 学習・承認・セッション・多言語意味検索は自前設計が必要。 |

**SchneeLearningとの差**: repo-lessonsは「教訓の保存と検索」に焦点。SchneeLearningは候補生成→検証→承認→Skill化→効果測定→失効までのライフサイクルと、クライアント横断・組織スコープ・日英対応を持つ。

## 2. ECNU-ICALK/AutoSkill

- URL: https://github.com/ECNU-ICALK/AutoSkill
- 論文: https://arxiv.org/abs/2603.01145（"AutoSkill: Experience-Driven Lifelong Learning via Skill Self-Evolution"）
- ライセンス: MIT（README）。スター587（検索結果時点）。

| 観点 | 確認した事実 |
| --- | --- |
| 目的 | 対話・軌跡から再利用可能Skillを抽出し、継続的に進化させる（Experience-driven Lifelong Learning）。 |
| アーキテクチャ | Python SDK + Web UI + OpenAI互換プロキシ。`autoskill/`, `SkillBank/`, `SkillEvo/`, `AutoSkill4Doc/`, `AutoSkill4OpenClaw/`。 |
| 保存形式 | `SKILL.md` を中心とするAgent Skill成果物。バージョン付きSkillBank。 |
| 検索 | 「ハイブリッド検索」と論文要旨で言及（詳細未確認）。 |
| 学習タイミング | 対話後のバックグラウンド抽出・マージ（論文ではオンライン応答とバックグラウンド学習の分離）。 |
| Skill生成 | 抽出→既存Skillと比較→add/merge/discard→バージョン更新。`SkillEvo` はreplay/evaluation/mutation/promotion。 |
| 指摘・失敗 | ユーザー要求・軌跡から抽出。詳細は論文参照（未確認部分あり）。 |
| 承認 | 論文・README上の自動化が中心。人間承認の仕組みは未確認。 |
| 重複排除 | マージ判定の存在は確認。アルゴリズムは未確認。 |
| 更新・失効 | バージョン更新・マージ。失効/取消は未確認。 |
| セッション管理 | 会話・軌跡の取り込み。セッション引き継ぎは未確認。 |
| マルチエージェント | モデル非依存のプラグイン層、OpenClaw連携。 |
| 多言語 | 中英のREADME/論文。対応言語の詳細は未確認。 |
| メンテ | 2026年に活発（論文・複数リリース）。 |
| セキュリティ制約 | 自動生成・自動マージ中心で、危険なSkillの検疫・承認の記述は未確認。 |
| 運用コスト | Python + LLM呼び出し。ローカル完結性は未確認。 |
| 適用可能性 | 高い: 経験→Skill抽象化、add/merge/discard、バージョン管理、SkillBank、評価–変異–昇格の考え方。低い: 自動昇格はそのまま採用しない（承認必須の設計）。 |

## 3. thedotmack/claude-mem

- URL: https://github.com/thedotmack/claude-mem
- ライセンス: Apache-2.0。スター123,199（確認日）。SHA `439263f`。

| 観点 | 確認した事実（README） |
| --- | --- |
| 目的 | セッション間で忘れるエージェントに記憶を提供する。 |
| アーキテクチャ | エージェントの横で「第二のエージェント」が観察を記録するプラグイン。ワーカーサービス。MCP検索ツール。 |
| 保存・検索 | ローカル記憶。詳細は docs.claude-mem.ai（今回は未取得）。 |
| 学習タイミング | セッション中の観察ストリーム。 |
| 統合 | Claude Code, Codex, Cursor, OpenCode ほか多数。一部クライアントは検索のみ。 |
| ライセンス/メンテ | Apache-2.0、活発。 |
| セキュリティ | ローカル実行、インストーラの同意フロー。詳細未確認。 |
| 適用可能性 | 高い: 複数クライアント対応、フックによる自動記録、検索ツールの提供。参考: インストール時の同意設計。 |

## 4. mem0ai/mem0

- URL: https://github.com/mem0ai/mem0 - Apache-2.0、70,620スター。SHA `01e7109`。

| 観点 | 確認した事実（README） |
| --- | --- |
| 目的 | AIエージェント/アプリ向けのメモリー層。 |
| アーキテクチャ | Python/TSライブラリ + 自己ホストサーバー + クラウド。ベクトルストア等のプラガブル構成。 |
| 学習 | 会話からメモリーを抽出。2026年4月の新アルゴリズムは「単一パスADDのみ」で更新/削除をしないとREADMEが説明。 |
| 検索 | ハイブリッド（ベクトル + BM25等）。NLP拡張でBM25・エンティティ抽出。 |
| エンティティ | エンティティ抽出・リンクによる検索ブースト。 |
| 評価 | READMEにLoCoMo/LongMemEval/BEAMの数値を掲載。ただし「管理プラットフォームの結果で、OSSは同一とは限らない」と明記。ベンダー主張として扱う。 |
| 更新・失効 | ADD-onlyで上書きしない（新アルゴリズム）。履歴の扱いは未確認。 |
| 適用可能性 | 高い: メモリー抽出の設計、ハイブリッド検索、評価の考え方。低い: クラウド前提の運用、ADD-onlyの無検証蓄積はそのまま採用しない。 |

## 5. letta-ai/letta

- URL: https://github.com/letta-ai/letta - Apache-2.0、25,755スター。SHA `8816d3a`。
- 目的: 状態を持つエージェント基盤。メモリーで学習・自己改善。
- READMEの事実: 旧称MemGPT。現行ソースは `letta-ai/letta-code`。npm `@letta-ai/letta-code`。V1 APIサーバーは `archive` ブランチに退役。
- 適用可能性: 高い: メモリーブロック/階層記憶の概念、エージェント状態管理。未確認: 具体アーキテクチャの現行詳細（今回はREADMEのみ）。

## 6. getzep/graphiti（と Zep）

- URL: https://github.com/getzep/graphiti - Apache-2.0、33,632スター。SHA `7a8efd5`。論文 arXiv:2501.13956。

| 観点 | 確認した事実（README） |
| --- | --- |
| 目的 | 時間的知識グラフ（context graph）を構築・検索する。 |
| データ | エンティティ、関係（事実の有効期間）、エピソード（来歴）、カスタム型（オントロジー）。 |
| 検索 | ハイブリッド（意味Embedding + BM25キーワード + グラフ探索）。 |
| 更新 | 事実の有効期間と無効化。増分更新。 |
| 保存先 | Neo4j, FalkorDB, Amazon Neptune, Relate（持ち込み）。Zepは独自のKonigエンジン。 |
| 適用可能性 | 高い: Episode→事実→来歴、時間的無効化、ハイブリッド検索。低い: グラフDB必須の重量運用（SchneeLearningはSQLite中心から始める）。 |

## 7. NousResearch/hermes-agent

- URL: https://github.com/NousResearch/hermes-agent - GitHubメタデータはNOASSERTION、READMEはMITバッジ。273,754スター。SHA `35ee9b9`。
- READMEの事実: 「自己改善するエージェント」。経験からSkillを作成し利用中に改善、知識の永続化を促し、過去会話を検索。FTS5によるセッション検索 + LLM要約。Honchoによるユーザーモデリング。agentskills.io互換。
- 適用可能性: 高い: 学習ループ・セッション検索・Skill改善の考え方。低い: 単一エージェント製品に閉じる設計。SchneeLearningは複数クライアントの中立基盤を目指す。

## 8. obra/superpowers

- URL: https://github.com/obra/superpowers - MIT、339,470スター。SHA `522986d`。
- 事実: コーディングエージェント向けの「ソフトウェア開発方法論」を、コンポーザブルなSkill群として提供。TDD、brainstorming、計画、並列エージェント、コードレビュー、worktree、Skill作成などのSkillを含む。Claude Code、OpenCode、Codex等多数対応。
- 適用可能性: 高い: 方法論のSkill化、開発ワークフローの部品化、複数クライアント対応。低い: 手法の強制ではなく、SchneeLearningは学習・検索・ガバナンスに集中する。

## 9. Agent Skills（標準）

- URL: https://agentskills.io/specification.md（確認 2026-12-17）
- 事実: ディレクトリ + `SKILL.md`（YAML frontmatter: `name`（必須、1-64、小文字英数字とハイフン）、`description`（必須、1-1024）、任意で `license`, `compatibility`, `metadata`, `allowed-tools`）。Progressive disclosure（メタデータ→本文→リソース）。`scripts/`, `references/`, `assets/` の慣例。Anthropic起源のオープン標準。
- 適用可能性: 採用（互換）。ただし SchneeLearning の制御メタデータはサイドカーに分離。

## 10. Model Context Protocol（MCP）

- URL: https://modelcontextprotocol.io/specification/2025-11-25（確認 2026-12-17）
- 事実: JSON-RPC 2.0。Host/Client/Server。サーバー機能: Resources, Prompts, Tools。クライアント機能: Sampling, Roots, Elicitation。ユーザー同意とツール安全性の原則。TS SDK `@modelcontextprotocol/sdk`（npm 1.32.2）。
- 適用可能性: 採用（クライアント連携の共通インターフェース、検索・Skill参照）。

## 11. Claude Code

- 公式ドキュメント: https://code.claude.com/docs/en/hooks（確認 2026-12-17）
- 事実: Hookイベント（SessionStart, UserPromptSubmit, PreToolUse, PostToolUse, PostToolUseFailure, Stop, StopFailure, SubagentStart/Stop, PreCompact, PostCompact, SessionEnd 等）。ハンドラ種別 command/http/mcp_tool/prompt/agent。Pluginの `hooks/hooks.json`。Skills、MCP、設定階層。`${CLAUDE_PLUGIN_ROOT}`。
- 未確認: 本体内セッション保存形式、ライセンス、MCP samplingの対応状況。
- 適用可能性: ファーストクラス対応。フックは短命・登録のみ。

## 12. OpenCode

- URL: https://github.com/anomalyco/opencode（旧 sst/opencode）- MIT、233,739スター。SHA `63c4a2d`。
- 公式ドキュメント: https://opencode.ai/docs/plugins/、https://opencode.ai/docs/skills/（確認 2026-12-17）
- 事実: プラグイン（`.opencode/plugins/`、設定配列）。V1 hooks: `event`, `chat.message`, `chat.params`, `permission.ask`, `tool.execute.before/after`, `shell.env`, `experimental.session.compacting` 等。V2ではドメイン別フック。イベント多数（session.*, file.edited, permission.* 等）。Skills: `.opencode/skills/<id>/SKILL.md`、互換パス `.claude/skills`, `.agents/skills`、HTTPカタログ、権限。MCP対応。
- 適用可能性: ファーストクラス対応。V1/V2の互換性をアダプターで吸収。

## 13. OpenSpec

- URL: https://github.com/Fission-AI/OpenSpec - MIT、77,283スター。SHA `3a36996`。CLI `@fission-ai/openspec` 1.6.0（ローカル確認）。
- 事実: schema駆動（spec-driven）。Changeのアーティファクト: `proposal.md` → `design.md`/`specs/**/spec.md` → `tasks.md`。`## ADDED/MODIFIED/REMOVED/RENAMED Requirements`、`### Requirement:`, `#### Scenario:`。`openspec validate --strict`。
- 適用可能性: 採用（本リポジトリの仕様管理）。

## 14. その他の関連OSS・標準

| 名称 | 事実 | 適用可能性 |
| --- | --- | --- |
| SQLite FTS5 | 標準SQLiteの全文検索。`trigram` トークナイザは3.34以降。Node 24.18の組込SQLite 3.53.1でtrigram/unicode61の動作をローカル確認。 | 採用（P0の中核） |
| Intl.Segmenter | ECMAScriptのUnicode単語分割。日本語の形態分割に利用可能。 | 採用（第一候補、フォールバック付き） |
| Transformers.js | ONNXベースのブラウザ/Node推論。`@huggingface/transformers` npm 4.3.2。 | P1で採用（任意） |
| multilingual-e5-small | 多言語Embeddingモデル（384次元）。 | P1候補（評価で確定） |
| sqlite-vec | SQLiteのベクトル拡張。npm 0.1.9。 | 候補（導入閾値未満は正確スキャン） |
| zarrita等のベクトルDB | 未調査 | 初期は不採用 |

## 15. SchneeLearningの差別化

1. **学習のガバナンス**: 候補→根拠→リスク→承認→有効化→効果測定→失効の一貫した監査可能なライフサイクル。repo-lessonsやMem0はこの全域をカバーしない。
2. **クライアント中立**: Claude CodeとOpenCodeをP0から同等に扱う。claude-memやHermesは特定製品/単一エージェントへの最適化が強い。
3. **日英バイリンガル**: 原文保持 + 分割 + trigram + Feature Hashing + 辞書 + 任意Embedding。repo-lessonsはtrigram中心、他は英語圏前提が多い。
4. **承認と実行権限の分離**: Skillの自動化が危険な操作へ直結しない。
5. **Local First**: 必須依存はGitとSQLiteのみ。Embedding・LLM・グラフDBなしでP0が成立する。
6. **評価基盤の分離**: RecallBench（検索）とLearningBench（学習）を独立に設計。
7. **誤学習への防御**: 一時要求と永続方針の区別、矛盾の保留、事実/推測/仮説の分離。

## 16. 未確認事項（実装前に確認）

- 各製品の最新の詳細アーキテクチャ（本分析はREADME/論文要約とrepo-lessonsのコード精査に基づく）。
- Claude Code / OpenCode のセッション保存形式とMCP sampling対応。
- Letta、AutoSkill、claude-memの内部検索アルゴリズムと承認機能。
- Agent Skills標準リポジトリのライセンスとバージョン。
- 各OSSの商標・ブランドポリシー（名称・ロゴを利用しない）。
