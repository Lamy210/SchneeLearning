# データフローと保存アーキテクチャ

| 項目 | 値 |
| --- | --- |
| Status | Proposed |
| Date | 2026-12-17 |
| Related | ADR-0004, ADR-0022, ADR-0028 |

## 1. データフロー図

```mermaid
flowchart TD
    subgraph Sources[入力源]
        HOOK[クライアントHook / Plugin]
        DIAG[Biome / tsc / Vitest / CI / レビュー]
        IMP[過去セッション / Git履歴 / PR]
        USR[ユーザーの指摘・訂正]
        EXT[外部Skill / 辞書 / ポリシー]
    end
    subgraph Local[ローカル（gitignored .schnee/local/）]
        EV[(events 追記専用)]
        JOB[(jobs 永続キュー)]
        CAND[(candidates / episodes)]
        SESS[(sessions / usage)]
        IDX[(search index / FTS5 / vectors)]
        AUM[(audit mirror / cache)]
        DB[(schnee.db WAL)]
    end
    subgraph Shared[Git正本（.schnee/）]
        KN[knowledge/*.json]
        SK[skills/<id>/SKILL.md + schnee.skill.json]
        POL[policies/*.json]
        GOV[governance/approvals, revocations]
        CFG[config.json]
        VER[verify/<sha>.json 証跡（任意）]
    end
    HOOK --> EV
    DIAG --> EV
    IMP --> EV
    USR --> EV
    EV --> JOB --> CAND
    CAND -->|承認| GOV
    GOV --> KN
    KN --> IDX
    SK --> IDX
    POL --> IDX
    SESS --> IDX
    IDX -->|検索| HOOK
    EXT -->|検疫・レビュー| SK
    KN <--> AUM
    VER --> Shared
    DB --- EV
    DB --- JOB
    DB --- CAND
    DB --- SESS
    DB --- IDX
```

## 2. 正本（Source of Truth）の一意化

| データ | 正本 | 派生物・キャッシュ | 喪失時の影響 |
| --- | --- | --- | --- |
| 承認済み知識レコード | Git `.schnee/knowledge/` | SQLite `knowledge_cache`、検索インデックス | インデックス再構築可能 |
| 承認済みSkill | Git `.schnee/skills/` | SQLite `skill_cache`、インデックス | 再構築可能 |
| 承認・失効記録 | Git `.schnee/governance/` | SQLite監査ミラー | ミラーは再構築可能 |
| 共有ポリシー | Git `.schnee/policies/` | SQLite `policy_cache` | 再構築可能 |
| 変更履歴 | Git履歴 | なし | 失うと監査不能（バックアップ必須） |
| ローカルイベント | SQLite `events` | なし（圧縮済みアーカイブ任意） | 学習材料の損失 |
| 学習候補・Episode | SQLite `candidates`/`episodes` | なし | 再生成可能だがコスト発生 |
| ジョブキュー | SQLite `jobs` | なし | 再登録可能（イベントから） |
| セッション情報 | SQLite `sessions`（スナップショットはGit/ファイル共有可） | セッション索引 | 再インポート可能（元ログが残る場合） |
| 検索インデックス | SQLite（再構築可能） | - | `schnee index rebuild` |
| 評価結果 | SQLite + `.schnee/evaluation/`（任意でGit） | なし | 再実行可能 |
| 利用履歴 | SQLite `usage` | なし | 効果測定の履歴損失 |
| キャッシュ | SQLite `cache` | - | 破棄可能 |
| 検証証跡 | `.schnee/verify/<sha>.json`（Git任意） | なし | 再生成可能（同一環境時） |

**原則**: SQLiteにしか存在しない承認状態を作らない。SQLiteからGitを再構築できないデータ（イベント、利用履歴）はバックアップ対象とする。

## 3. GitとSQLiteの同期

### 書込経路（承認）

1. 承認サービスが候補と内容ハッシュを検証する。
2. `ApprovalRecord` をメモリ上で生成し、既存の監査チェーン末尾のハッシュを `prevHash` に入れる。
3. 対象ファイル一式（承認記録・知識/Skill・マニフェスト）を一時領域に書き、`ApprovalManifest.manifestDigest` と全ファイルのハッシュを検証する。
4. 検証済みファイルを単一のGit操作で反映する。チェーン先頭の更新は正本ref `refs/schnee/governance/<scopeKey>` への expected old OID 付きCASとし、作業ツリーはミラーとして同一内容を書く。コミット不可の環境では `pending-manifest.json`（expectedFiles + digests + completion marker）を書いて冪等に完了させる。承認記録だけが先行した状態はマニフェストで検出・再処理する。
5. Gitコミット成功後にSQLiteキャッシュを更新し、インデックスを更新する（Gitが先、キャッシュは後）。
6. チェーン追記は正本refへのCAS（expected old OID）で直列化し、WorktreeやSQLite DBに依存しない。同一承認の再適用は内容ハッシュ一致で no-op とする。

### 読込・照合経路（起動時／`schnee sync`）

1. 正本ref `refs/schnee/governance/<scopeKey>` のチェーンを読み、作業ツリーのミラーと照合する（正本refを優先）。各レコードの `contentHash` を計算する。
2. SQLiteキャッシュと比較し、追加・変更・削除を検出する。
3. 承認記録のハッシュチェーンを検証する。破損・改ざんを検出したら該当知識を `Quarantined` として扱い、警告する。
4. チェーン先頭をローカルの `GovernanceWatermark`（最後に確認したチェーン先頭・位置）と比較する。Git側が後退している場合（ブランチ切替、force push、古いバックアップ）は**巻き戻し**と判定し、影響対象を `Quarantined` にして人間の明示確認まで有効化しない（fail closed）。
5. 失効記録を適用する（失効は常に有効化より優先）。
6. インデックスを差分更新する。不整合が広範囲なら全再構築する。
7. 正常完了後、検証済みのチェーン先頭で `GovernanceWatermark` を更新する。

### 競合・部分失敗

| 状況 | 挙動 |
| --- | --- |
| 同一知識の並列承認 | 内容ハッシュとversionで楽観ロック。敗者は再試行または人間へ。 |
| Git checkoutの切替 | 起動時に照合。正本refを優先し、作業ツリーはミラーとして差分を再構築する。 |
| 書込途中でクラッシュ | 一時ファイルは無視。完了ファイルのみ有効。承認記録先行のため再処理可能。 |
| SQLite破損 | `.schnee/local/schnee.db` を退避し、Gitから知識・承認を、イベントはバックアップから復元。 |
| 承認記録のハッシュ不一致 | 該当知識を無効扱い、監査警告、人間レビュー必須。 |
| 重複イベント | `event_key` の一意制約（正準定義は `data-contracts.md` §5: クライアント種別・インスタンスID・セッションID・イベント種別・外部ID（なければ時刻/内容ハッシュ））。externalId欠落時も正当な再送を失わない。同一キーで内容が異なる場合は競合として保存する。 |
| 同一候補の二重処理 | ジョブの `idempotency_key` と候補の `pipeline_version` で防止。 |

## 4. 並列アクセス

- SQLite: WALモード、`busy_timeout=5000`、書込は短いトランザクション（`BEGIN IMMEDIATE`）、読込は並列可。
- 単一マシン内の複数クライアント・複数Worktreeは、同一プロジェクトなら同一DBを共有できるが、**Worktreeごとに `.schnee/local/` を分離することを推奨**（設定で選択）。
- 複数端末間でSQLiteファイルを共有しない（WALを含め同期禁止）。端末間はGit知識と明示的エクスポートで行う。
- Git操作はパス限定。他者のstaged/untracked変更を変更・stage・commitしない。

## 5. バックアップ・復元・移行

| 種別 | 方法 | 頻度（推奨） | 検証 |
| --- | --- | --- | --- |
| Git知識 | リモートへのpush、タグ | 日次/変更時 | `schnee doctor --verify-git` |
| SQLite | `schnee backup --out <path>`（SQLite Online Backup API、WAL整合） | 日次 | `schnee backup verify <path>` |
| 設定・ポリシー | Git | 変更時 | スキーマ検証 |
| 監査証跡 | Git + 外部エクスポート | 変更時 | ハッシュチェーン検証 |

- **リストア**: `schnee restore --db <backup>` 後、`schnee sync && schnee index rebuild`。
- **スキーマ移行**: `schema_migrations` テーブルで版管理。前方互換のマイグレーションのみ自動適用し、破壊的変更はバックアップを必須にする。
- **インデックス再構築**: `schnee index rebuild --all`。Gitとイベントから決定的に再生成できる。

## 6. データ保持と削除

| データ | 既定保持 | 削除手段 |
| --- | --- | --- |
| ローカルイベント | 90日（設定可） | `schnee prune --before <date>` |
| 生セッションログ | ローカルのみ、30日（設定可） | 自動期限切れ、手動削除 |
| スナップショット | 明示削除まで（機密区分による） | `schnee session forget <id>` |
| 承認・失効記録 | 永続（監査） | 削除しない（失効で対応） |
| バックアップ | 設定による | 運用者 |

**注意**: Git履歴や共有済み複製からの完全削除は保証できない。機密情報はそもそも保存前に除去する（多層防御）。詳細は `docs/specifications/security-model.md`。
