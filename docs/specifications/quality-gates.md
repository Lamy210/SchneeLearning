# 品質ゲート仕様（Biome・Lefthook・ローカル検証）

| 項目 | 値 |
| --- | --- |
| Status | Accepted（ツール方針）/ Proposed（詳細設定） |
| Version | 0.1 |
| Date | 2026-12-17 |
| Related | ADR-0025, ADR-0026, `docs/specifications/quality-feedback-learning.md` |
| Requirements | QG-001〜QG-0xx |

## 1. 目的

GitHub Actionsが利用できない環境でも、ローカルで再現可能な品質保証を成立させる。Gitフックを唯一の強制境界にせず、検証コマンド・証跡・レビューを組み合わせる。

## 2. ツールチェーン

| 用途 | ツール | 備考 |
| --- | --- | --- |
| ランタイム（配布） | Node.js 24 LTS | npm配布CLI |
| ランタイム（開発） | Bun（互換） | インストール・テスト高速化。ロックファイルは1つに統一 |
| 言語 | TypeScript（strict） | `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes` 等を検討 |
| ビルド/型 | TypeScript Compiler（`tsc`） | 型検査は `--noEmit`、ビルドは別設定 |
| フォーマット/Lint | Biome | コードと設定（TS/JS/JSON）の formatter + linter。unsafe自動修正は既定禁止。Markdown仕様は `tools/spec` のリンタで検査する |
| テスト | Vitest | unit / integration / e2e を分離 |
| フック | Lefthook | 既存フックを上書きしない |
| 依存境界 | dependency-cruiser | `docs/architecture/overview.md` の依存ルール |
| 機密検査 | secretlint（第一候補、npm 14.1.0） | 代替: gitleaks（Goバイナリ）。npmのgitleaksパッケージは公式バイナリと同一とは限らないため注意 |
| 仕様検証 | OpenSpec CLI | `openspec validate --strict` |
| Skill検証 | Schneeスキーマ + Agent Skills規則 | `skills-ref validate` 互換チェック（任意） |
| スキーマ | Zod | レコード・設定・イベント |

- QG-001: バージョンは厳密にピン留めし、ロックファイルをコミットする。
- QG-002: ツールの追加はADRまたは本仕様の改訂で行う。

## 3. 品質ゲート

### 3.1 Pre-commit（高速・変更対象中心）

| # | チェック | コマンド例 | 失敗時 |
| --- | --- | --- | --- |
| 1 | 変更ファイルのBiome format/lint | `biome check --staged`（対象限定） | ブロック |
| 2 | 機密情報検査 | `gitleaks protect --staged` | ブロック（除外設定は人間承認） |
| 3 | スキーマ検証（知識・Skill・設定） | `schnee validate --changed` | ブロック |
| 4 | OpenSpec検証（変更されたchange/spec） | `openspec validate <item> --strict` | ブロック |
| 5 | 巨大ファイル・バイナリ混入 | サイズ上限スクリプト | ブロック |

- QG-010: pre-commitでは型検査・全テストを実行しない（速度のため）。ただし変更が型定義に影響する場合はpre-pushで必ず実行する。
- QG-011: Biomeのunsafeな自動修正（`--write --unsafe`）をデフォルトで禁止する。使用は明示オプトイン＋差分レビュー。

### 3.2 Pre-push

| # | チェック | コマンド例 |
| --- | --- | --- |
| 1 | 型検査 | `tsc --noEmit` |
| 2 | ユニットテスト | `vitest run --project unit` |
| 3 | ビルド | `bun run build`（tsc or bundler） |
| 4 | アーキテクチャ境界 | `depcruise src --config .dependency-cruiser.cjs` |
| 5 | OpenSpec全体検証 | `openspec validate --all --strict` |
| 6 | 依存関係監査 | `bun audit`（または `npm audit`） |

### 3.3 最終マージ前（手動/PRチェックリスト）

| # | チェック |
| --- | --- |
| 1 | 統合テスト（SQLite、Git、クライアント模擬） |
| 2 | E2E（両クライアントのイベント再生） |
| 3 | セキュリティ評価（`docs/evaluation/security-evaluation.md`） |
| 4 | 独立レビュー（生成者と別のエージェント/人間） |
| 5 | 検索評価（検索変更時: RecallBench smoke） |
| 6 | 学習評価（学習変更時: LearningBench smoke） |
| 7 | ローカル検証証跡の添付 |

## 4. Lefthook設定

`.lefthook.yml`（または `lefthook.yml`）の初期案:

```yaml
min_version: 2.0.0
pre-commit:
  parallel: true
  commands:
    biome:
      glob: "*.{ts,tsx,js,jsx,json,jsonc}"
      run: bunx biome check --staged --no-errors-on-unmatched
    secrets:
      run: bunx gitleaks protect --staged --redact
    schema:
      run: bun run validate:changed
    openspec:
      run: bun run openspec:validate:changed
pre-push:
  parallel: false
  commands:
    typecheck:
      run: bun run typecheck
    unit:
      run: bun run test:unit
    build:
      run: bun run build
    arch:
      run: bun run check:arch
    openspec-all:
      run: openspec validate --all --strict
```

- QG-020: `lefthook install` 前に既存の `.husky/`・`.git/hooks/*` を検出し、上書き・削除しない。既存フックがある場合は、統合方法を提示し人間の確認を求める。
- QG-021: `--no-verify` の使用は禁止しないが、PRに理由と代替検証の証跡を要求する。
- QG-022: フックは開発者体験のためであり、セキュリティ境界ではない。承認・権限検査はアプリケーション側で行う。

## 5. ローカル検証証跡（CI非依存）

`schnee verify --attest [--record <path>]` は、対象コミットSHAに紐づく `VerificationAttestation`（`data-contracts.md` 第14節）を生成する。

- QG-030: 証跡は `commit`, `dirty`, `environment`, `toolVersions`, 各チェックの `command`, `exitCode`, `durationMs`, `outputDigest`, `result` を含む。
- QG-031: 既定の出力先は `.schnee/local/verify/<sha>.json`。共有・PR添付用は `.schnee/verify/<sha>.json`（Git管理、任意）。
- QG-032: 証跡は「実行した事実」を示すものであり、正しさの証明ではない。PRレビューで内容を確認する。
- QG-033: 未コミット変更がある場合は `dirty: true` とし、対象SHAとの不一致を明示する。
- QG-034: CIが有効な場合はCI結果と照合し、食い違いを報告する。
- QG-035: 証跡には検証対象の完全な識別子（Git tree hash、未コミット差分のダイジェスト、検証コマンド定義のハッシュ、設定ファイルのハッシュ）を含める。
- QG-036: `schnee verify --check <attestation>` により、証跡の内容と現在の作業ツリーを独立に照合できる。不一致は失敗とする。
- QG-037: 共有用の証跡には署名（Git署名またはSigstore等）を任意で付与でき、検証側は署名を確認できる。署名なしの証跡は「ローカル主張」として扱う。
- QG-038: 署名なしのローカル証跡をマージ判断に使えるのは、CIが利用できない場合に限り、PRに添付され、レビュー担当が対象SHA・dirty状態・チェック内容を確認した場合のみとする。CIが利用可能な場合はCI結果を必須とする。

## 6. Worktree・部分ステージング・並列エージェント

- QG-040: 自分が変更したファイルのみをstage/commitする。`git add -A`/`git add .` を推奨しない（禁止はしないが、並列エージェント環境では禁止ポリシーを推奨）。
- QG-041: 他エージェントの変更を無断で修正・ステージ・コミットしない。衝突検知時は停止して報告する。
- QG-042: Worktreeごとに `.schnee/local/` を分離できる（推奨）。共有する場合はSQLiteの並列書込制約を理解して使う。承認・失効チェーンの追記ロックはWorktreeやDBに依存せず、共通Gitディレクトリ（`git rev-parse --git-common-dir`）配下のロックまたはGit ref CASで排他する。
- QG-043: `git commit` はパス限定（`git commit --only -- <paths>`）を用い、無関係なstaged変更を巻き込まない。
- QG-044: 破壊的操作（`git reset --hard`, `checkout -- .`, `clean -fd`）は人間の明示承認なしに行わない。
- QG-045: フック実行中に他プロセスが作業ツリーを変更する可能性を考慮し、検証対象をロックまたはスナップショット化する。

## 7. アーキテクチャ境界検査

- dependency-cruiser ルール: `shared` への逆依存禁止、`learning/retrieval/skill → connect/cli` 禁止、循環禁止、クライアント固有コードの閉じ込め（`connect/claude-code` と `connect/opencode` の相互依存禁止）。
- QG-050: 境界違反はpre-pushで失敗し、例外はコメント付きの明示設定のみ。
- QG-051: 例外は理由と有効期限を記録する。

## 8. 多言語・学習の回帰評価

| 種別 | 契機 | 最小チェック |
| --- | --- | --- |
| 日英検索の回帰 | `retrieval/` または辞書・トークナイザ変更 | RecallBench smoke（各カテゴリ少数ケース、権限・失効ケース必須） |
| 学習の回帰 | `learning/` または承認・スキーマ変更 | LearningBench smoke（誤学習率、一時要求の昇格チェック） |
| Skill回帰 | `skill/` 変更 | 不正遷移、承認競合、未承認エクスポート禁止 |
| セキュリティ回帰 | すべて | 失効混入0、権限違反0、秘密混入0 |

- QG-060: smokeは高速（既定5分以内）に保ち、full評価は手動/ナイトリーで行う。
- QG-061: 評価の基準値はコードに埋め込まず、評価設定ファイルで管理し、変更時に理由を記録する。

## 9. 開発環境のセットアップ

```sh
mise install        # Node 24 / Bun（mise または相当）
bun install         # 単一ロックファイル
lefthook install    # 既存フックを確認してから
bun run check       # biome + tsc + test + arch + openspec
```

- QG-070: `bun run check` で全ローカル検査を一括実行できる。
- QG-071: Windows/macOS/Linux を公式サポート対象とし、パス区切りとシェル差異をテストする（CIなしでもローカルでOS依存テストを実行可能にする）。
- QG-072: Node 24 LTS以外のサポート状況は `engines` とDoctorで明示する。

## 10. テスト戦略

| ID | 要件 |
| --- | --- |
| QG-080 | テストは unit / integration / e2e を分離し、各層の責務を文書化する。unitは純粋関数・スキーマ、integrationはSQLite/Git/アダプター、e2eはクライアントイベント再生とする。 |
| QG-081 | 状態機械（Skillライフサイクル、スコープ解決、RRF、ジョブキュー、承認チェーン）はプロパティベース／モデルベーステストで検証する。全遷移網羅、不変条件、CAS競合、冪等性を含む。乱数シードと縮小（shrink）結果を記録する。 |
| QG-082 | パーサー（SKILL.md frontmatter、イベントJSONL、検索クエリ、設定JSON）はファジング対象とする。クラッシュ・無限ループ・不正なメモリ増大を失敗とする。 |
| QG-083 | ミューテーションテストを重要なモジュール（承認、スコープ、検索融合、状態遷移）に適用し、ミューテーションスコアの暫定目標（既定60%、評価で調整）を下回る場合はテストを追加する。 |
| QG-084 | クライアントアダプターとSQLiteドライバーは共通の適合テストスイートを持ち、新実装はこれを通過しなければならない。 |

- プロパティベーステストは `fast-check`（MIT）を候補とし、採用時にライセンスを確認する。
- モデルベーステストは仕様の状態遷移表をモデルとして実行し、実装との差分を検出する。
- ファジングは決定的シードで再現可能にする。
- ミューテーションはナイトリーまたは手動で実行し、pre-pushには含めない（時間）。

## 11. 受入条件

| ID | 条件 |
| --- | --- |
| QG-AC-01 | クリーンな環境で `lefthook install` が既存フックを壊さない。 |
| QG-AC-02 | pre-commit/pre-push が定義どおり実行され、失敗時にブロックする。 |
| QG-AC-03 | `schnee verify --attest` がコミットSHA付き証跡を生成する。 |
| QG-AC-04 | アーキテクチャ境界違反を検出する。 |
| QG-AC-05 | unsafe自動修正が既定で無効。 |
| QG-AC-06 | 並列エージェント環境で他者の変更をstageしないテストが通る。 |
| QG-AC-07 | OpenSpec strict検証が全change/specで成功する。 |
| QG-AC-08 | 日英回帰smokeが実行できる。 |

## 12. 未決事項

- 機密検査ツールの最終選定（gitleaks vs secretlint）。
- dependency-cruiser のルールセット確定。
- BunとNodeの二重実行を避けるための役割分担の最終確定（ADR-0002）。
- WindowsでのLefthookとサンドボックスの挙動。
