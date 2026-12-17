## ADDED Requirements

### Requirement: TypeScript strict 設定
`QG-101` プロジェクトは TypeScript を strict モードでコンパイルし、`noUncheckedIndexedAccess`、`exactOptionalPropertyTypes`、`noImplicitOverride` を有効にしなければならない（SHALL）。型エラーは pre-push ゲートで失敗させなければならない（SHALL）。

#### Scenario: strictフラグが有効
- **WHEN** `tsc --noEmit` がプロジェクト設定で実行される
- **THEN** strict系フラグが有効で、型エラーがあれば非ゼロ終了する

#### Scenario: 暗黙のanyを導入
- **WHEN** ソースファイルが暗黙の `any` を導入する
- **THEN** 型検査が失敗し、pushがブロックされる

#### Scenario: 実行時境界は検証する
- **WHEN** 外部JSONをパースする
- **THEN** `unknown` として扱い、キャストではなくZodで検証する

### Requirement: Biomeを唯一のフォーマッタ・リンタとする
`QG-102` プロジェクトはフォーマットとLintにBiomeを使わなければならない（SHALL）。unsafeな自動修正は既定で無効にしなければならない（SHALL）。使用には明示的なオプトインと差分レビューを要求しなければならない（SHALL）。

#### Scenario: 既定のチェック
- **WHEN** pre-commit で `biome check` が実行される
- **THEN** ステージ済みファイルの整形・Lint違反が報告され、コミットがブロックされる

#### Scenario: unsafe修正は暗黙に適用されない
- **WHEN** ルールがunsafeな修正を提示する
- **THEN** 既定コマンドでは適用されない

#### Scenario: 明示的なunsafe修正
- **WHEN** 開発者が明示的なunsafeフラグを指定する
- **THEN** レビュー用の差分が生成され、自動コミットはされない

### Requirement: Lefthookゲートは既存フックを保存する
`QG-103` Lefthookのインストールは、既存のGitフック（`.git/hooks/*`、Husky等）を人間の明示確認なしに上書き・削除してはならない（SHALL NOT）。

#### Scenario: 既存フックを検出
- **WHEN** `lefthook install` が既存フックを置換しようとする
- **THEN** コマンドは停止し、既存フックを報告して確認を要求する

#### Scenario: pre-commitゲート
- **WHEN** コミットを作成する
- **THEN** ステージ済みのBiome、機密検査、スキーマ検証、変更分のOpenSpec検証が実行される

#### Scenario: pre-pushゲート
- **WHEN** pushを試みる
- **THEN** 型検査、ユニットテスト、ビルド、アーキテクチャ検査、OpenSpec全体のstrict検証が実行される

#### Scenario: バイパスは可視化される
- **WHEN** `--no-verify` でコミットする
- **THEN** Pull Requestに理由と代替の検証証跡が要求される

### Requirement: ローカル検証証跡
`QG-104` `schnee verify --attest` は、対象コミットSHAに束縛された `VerificationAttestation` を生成しなければならない（SHALL）。これには環境、ツール版、各チェックのコマンド、終了コード、所要時間、出力ダイジェスト、検証対象の完全な識別子（Git tree hash、未コミット差分ダイジェスト、コマンド定義ハッシュ）を含み、`schnee verify --check` で独立に照合できなければならない（SHALL）。

#### Scenario: クリーンなコミット
- **WHEN** コミット `abc123` のクリーンなチェックアウトで検証する
- **THEN** 証跡に `commit: abc123`、`dirty: false` が記録され、全チェック合格時のみ `result: passed` となる

#### Scenario: 未コミット変更がある
- **WHEN** 未コミットの変更が存在する
- **THEN** 証跡は `dirty: true` を記録し、そのコミットを検証済みとは主張しない

#### Scenario: チェック失敗
- **WHEN** いずれかのチェックが非ゼロ終了する
- **THEN** 証跡は失敗を記録し `result: failed` となる

#### Scenario: 共有用の証跡
- **WHEN** 証跡を共有用に書き出す
- **THEN** `.schnee/verify/` に保存され、Pull Requestでレビューできる

### Requirement: Worktreeと部分ステージングの安全
`QG-105` ツールとエージェントは、自分が変更したファイルのみをステージ・コミットしなければならない（SHALL）。他エージェントの変更を修正してはならない（SHALL NOT）。破壊的なGit操作には人間の承認を要求しなければならない（SHALL）。

#### Scenario: 並列エージェントの変更が存在
- **WHEN** エージェントが自分の作業をコミットする
- **THEN** 自分のパスのみがコミットされ、他のステージ済み変更は変更されない

#### Scenario: 破壊的操作
- **WHEN** `git reset --hard`、`git clean -fd` 等が要求される
- **THEN** 人間の明示承認後のみ実行される

#### Scenario: Worktree分離
- **WHEN** 複数のWorktreeが同時に動く
- **THEN** 各Worktreeが分離した `.schnee/local/` データベースを使える

### Requirement: アーキテクチャ境界を強制する
`QG-106` 静的依存検査は、`docs/architecture/overview.md` の依存ルール（循環、内側モジュールから外側クライアントへの依存、クライアント固有コードの漏洩）に違反した場合に失敗しなければならない（SHALL）。

#### Scenario: 循環を導入
- **WHEN** `learning` が `connect` をimportし、`connect` が `learning` をimportする
- **THEN** 依存検査は循環を報告し、pre-pushが失敗する

#### Scenario: 文書化された例外
- **WHEN** 例外が必要になる
- **THEN** 設定に理由と有効期限を明記する

### Requirement: 機密情報と依存関係の検査
`QG-107` pre-commit はステージ済み内容の機密検査を行わなければならない（SHALL）。push前に依存監査を実行しなければならない（SHALL）。検出結果は、人間承認済みの例外がない限りブロックする。

#### Scenario: ダミー秘密をステージ
- **WHEN** テスト用APIキーがステージされる
- **THEN** 機密検査がコミットをブロックし、出力では値を伏せる

#### Scenario: 脆弱な依存
- **WHEN** 監査が既知の脆弱性を報告する
- **THEN** pushをブロックするか、承認付きの例外を記録する

### Requirement: OpenSpec検証ゲート
`QG-108` 変更されたOpenSpec項目はコミット前にstrict検証されなければならない（SHALL）。全項目はpush前にstrict検証されなければならない（SHALL）。

#### Scenario: 不正なChange
- **WHEN** ChangeにScenarioがない、またはヘッダが不正である
- **THEN** `openspec validate <item> --strict` が失敗し、コミットがブロックされる

#### Scenario: ベースラインspecが存在しない
- **WHEN** `openspec/specs/` にcapability specがない
- **THEN** Changeの検証は成功する（差分は自己完結している）

### Requirement: CLI package is installable and reversible
`QG-109` The package SHALL expose a `schnee` binary, SHALL be installable and uninstallable without leaving modified client configuration, and `schnee doctor` SHALL report environment readiness (Node, Git, SQLite/FTS5, hooks, OpenSpec).

#### Scenario: Package contents
- **WHEN** `npm pack` runs
- **THEN** the tarball contains the built CLI, the bin entry, and the license, and no local database, attestation, or secret

#### Scenario: Install and uninstall
- **WHEN** the CLI is installed and then uninstalled
- **THEN** no client hook or configuration remains modified without consent

#### Scenario: Doctor
- **WHEN** `schnee doctor` runs in a supported environment
- **THEN** it checks Node 24, Git, FTS5 availability, hook status, and OpenSpec, and exits non-zero on a blocking issue

### Requirement: State machines are property and model tested
`QG-110` State machines (skill lifecycle, scope resolution, RRF fusion, job queue, approval chain) SHALL be verified with property-based and model-based tests covering all transitions, invariants, CAS races, and idempotency, with recorded seeds and shrunk counterexamples.

#### Scenario: Illegal transition discovered
- **WHEN** the model allows a transition the implementation rejects (or vice versa)
- **THEN** the test fails with the seed and the minimal counterexample

#### Scenario: CAS race
- **WHEN** two transitions are applied concurrently in the model
- **THEN** exactly one succeeds and invariants hold

### Requirement: Parsers are fuzzed
`QG-111` Parsers for SKILL.md frontmatter, event JSONL, search queries, and configuration JSON SHALL be fuzz targets; crashes, hangs, and unbounded memory growth SHALL be treated as failures.

#### Scenario: Malformed input
- **WHEN** a fuzz input contains truncated UTF-8 or huge nesting
- **THEN** the parser returns a validation error and does not crash or hang

#### Scenario: Reproducible crash
- **WHEN** a crash is found
- **THEN** the seed and input are saved as a regression fixture

### Requirement: Mutation testing guards critical modules
`QG-112` Mutation testing SHALL be applied to critical modules (approval, scope, retrieval fusion, lifecycle), and a score below the configured threshold SHALL fail the scheduled run.

#### Scenario: Surviving mutant
- **WHEN** a mutant in the approval logic survives
- **THEN** the report lists it and the scheduled check fails until a test covers it

### Requirement: Conformance suites exist for adapters and drivers
`QG-113` Client adapters and SQLite drivers SHALL pass a shared conformance suite before use.

#### Scenario: New driver
- **WHEN** a SQLite driver adapter is added
- **THEN** it passes FTS5, transaction, WAL, busy timeout, BLOB, and extension-loading conformance tests or is rejected
