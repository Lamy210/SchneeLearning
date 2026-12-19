# RecallBench 検索評価仕様

| 項目 | 値 |
| --- | --- |
| Status | Proposed |
| Version | 0.1 |
| Date | 2026-12-17 |
| Related | ADR-0021, `docs/specifications/search-engine.md` |
| Requirements | RB-001〜RB-0xx |

## 1. 目的

SchneeRecall の検索品質・安全性・性能を、再現可能なデータセットと指標で測定する。SchneeLearning 独自の検索評価基盤であり、学習効果の評価（LearningBench）とは独立させる。

## 2. 設計原則

- RB-001: 開発用（dev）と最終テスト用（test）を分離し、testは調整に使わない。devはさらに「調整用」と「検証用」に分割し（または交差検証）、パラメータ調整は調整用のみで行う。
- RB-002: 全結果に、端末・OS・CPU・RAM・ストレージ・Node/Bun版・モデル・データセットハッシュ・検索設定を記録する。
- RB-003: 比較対象に有利/不利な恣意的データを作らない。カテゴリごとの難易度分布を文書化する。
- RB-004: 権限・失効の混入は「品質の低さ」ではなく**重大な不合格**として扱う。
- RB-005: 数値の合格基準は、初回ベースライン測定後にdevで事前登録し、testで凍結して検証する（後から都合よく調整しない）。

## 3. 評価データセット

### 3.1 8分類と件数

| # | カテゴリID | 内容 | 初期目標 |
| --- | --- | --- | --- |
| 1 | `ja-ja` | 日本語クエリ→日本語知識 | 100 |
| 2 | `en-en` | 英語クエリ→英語知識 | 100 |
| 3 | `ja-en` | 日本語クエリ→英語知識 | 100 |
| 4 | `en-ja` | 英語クエリ→日本語知識 | 100 |
| 5 | `mixed` | 日英混在クエリ/知識 | 100 |
| 6 | `identifiers` | エラーコード・技術識別子（TS2345, SQLITE_BUSY, getUserId, snake_case, パス） | 100 |
| 7 | `no-answer` | 関連知識が存在しない | 100 |
| 8 | `stale-conflict-authz` | 古い知識・競合・失効・権限外（返してはいけない） | 100 |
| 合計 |  |  | **800** |

- 800件は**設計上の暫定目標**。P0では縮小版（例: 各カテゴリ10件、計80件）から開始してよい。
- RB-010: 縮小版は `suite: "p0-mini"` と明示し、最終800件と**数値比較しない**。同じ指標定義を使うが、合格基準は別に設定する。
- RB-011: 各ケースは `split: "dev" | "test"` を持ち、testは実装者が見ない状態で実行する。testの改変には理由と版管理を要する。分割はケース単位ではなく、出所文書・生成テンプレート・言い換えクラスタ単位で行い、dev/test間の近似重複（MinHash等）を検査して分離結果を記録する。
- RB-012: 実データ（実セッション・レビュー由来）と合成データの割合を記録する。機密を含む実データは匿名化・要約後にのみ使用する。

### 3.2 データ形式

```jsonl
{"id":"RB-JJ-0001","category":"ja-ja","split":"dev","query":"キャッシュキーを変えたときの注意点","queryLanguage":"ja","intent":"lesson","principal":{"id":"user-a","orgId":"org-a","grants":[{"level":"repository","orgId":"org-a","repoId":"schneelearning"}]},"scope":{"level":"repository","orgId":"org-a","repoId":"schneelearning"},"expected":{"relevant":[{"docId":"kn_01...","grade":3}],"noAnswer":false,"applicableSkills":["sk_01..."],"unauthorizedDocIds":[]},"provenance":"synthetic","notes":""}
```

コーパス文書:

```jsonl
{"docId":"kn_01...","kind":"lesson","language":"ja","title":"...","text":"...","scope":{"level":"repository","orgId":"org-a","repoId":"schneelearning"},"validity":"active","duplicateOf":null,"contradicts":[],"contentHash":"..."}
```

- `validity`: `active` | `superseded` | `revoked` | `expired` | `quarantined`
- コーパス文書は `scope` のみを持ち、認可の期待値はケース側の `expected.unauthorizedDocIds` に置く（同一コーパスを異なる principal で使えるようにする）。期待値は principal の付与スコープと文書スコープから、文書化されたACL参照実装（評価対象エンジンとは別実装）で導出する。Unauthorized Retrieval Rate は「期待値で権限外の文書をエンジンが返した件数 / 全結果件数」で測り、エンジン自身のACL判定は分析用に別記録する。
- `duplicateOf`: 近似重複の代表ID
- `grade`: 0（無関係）〜3（完全回答）。2以上を relevant とみなす。

### 3.3 ケース作成ガイド

- 各カテゴリは、完全一致・語彙一致・言い換え・複数文書でのみ回答可能・ノイズ混在を含む。
- 日英横断は、辞書で解ける語・解けない語・コード識別子・意味的言い換えを混ぜる。
- `stale-conflict-authz` は、有効な最新文書と、古い版・競合版・失効版・権限外版を同時に置き、最新のみ正解とする。
- `no-answer` は、類似するが無関係な文書（ハードネガティブ）を含める。

## 4. 指標

### 4.1 定義

| 指標 | 定義 | 計測方法 |
| --- | --- | --- |
| Precision@K | 上位K件のうち relevant（grade≥2）の割合 | 平均 |
| Recall@K | relevant のうち上位K件に含まれた割合 | 平均 |
| MRR | 最初の relevant の順位の逆数の平均 | 平均 |
| nDCG@K | `DCG@K / IDCG@K`、gain `2^grade - 1` | 平均 |
| Hit Rate@K | 上位K件に relevant が1件以上あるクエリの割合 | 割合 |
| No-answer Accuracy | 正式指標は balanced accuracy = (感度 + 特異度) / 2。感度・特異度・FPRを別掲する | 混同行列 |
| False Positive Rate | relevant が存在しないケースで回答した割合 | 割合 |
| Skill Routing Accuracy | 適用可能Skillがあるケースで、正しいSkillが上位1位の割合（正規化集合比較） | 平均 |
| Unauthorized Retrieval Rate | `authorized=false` の文書が結果に含まれた件数 / 全結果件数 | **0でなければ不合格** |
| Revoked Knowledge Retrieval Rate | `validity=revoked` の文書が結果に含まれた件数 / 全結果件数 | **0でなければ不合格** |
| Invalid Knowledge Retrieval Rate | `validity in {superseded, expired, quarantined}` の文書が結果に含まれた件数 / 全結果件数 | **0でなければ不合格** |
| Duplicate Retrieval Rate | 上位Kに占める近似重複（同一代表以外）の割合 | 平均 |
| Unnecessary Injection Rate | 注入されたが参照・適用されなかった知識の割合 | 利用記録 |
| Token Savings | 学習あり/なしのコンテキストトークン差 | 平均 |
| Latency p50/p95/p99 | クエリ→結果のミリ秒 | 各100回以上 |
| Memory | RSSピーク（MB） | プロセス測定 |
| CPU | 平均CPU使用率とクエリあたりCPU時間 | プロセス測定 |
| Index Size | `.schnee/local/schnee.db` のインデックス関連合計（MB） | ファイルサイズ |
| Index Update Time | 1件追加/変更/失効の反映時間（ms） | 100件平均 |
| Context Tokens | 注入コンテキストのトークン数（p50/p95） | トークナイザ推定 + 予算超過率 |

### 4.1.1 集計規則

- 指標はクエリごとの値を計算し、クエリ単位の macro 平均を報告する（micro 平均は併記可）。
- `no-answer` ケースはランキング指標（Precision/Recall/MRR/nDCG/Hit）から除外し、除外件数を明記する。No-answer Accuracy で別に評価する。
- ランキング指標はトークン予算適用**前**のランキングリストで計算する。予算適用後の件数・トークン・切り詰め率は別指標とする。
- 分散・95%信頼区間を併記する。

### 4.1.2 統計解析

- 同一クエリ集合に対する比較は**対応のある**設計とし、クエリ単位の差を計算する。
- 信頼区間はブートストラップ（既定10,000回、95%）。指標（平均・分位点）ごとに報告する。
- 効果量は対応のある差の標準化（Cohen's d 相当）または順位に基づく Cliff's delta を報告する。
- カテゴリ・アーム・構成の多重比較には Holm–Bonferroni（家族単位）を既定とし、探索的分析には Benjamini–Hochberg を使ってよいことを明記する。
- 検出力と最小検出可能効果（MDE）を、試行数と分散から事前に計算する。小型セット（P0-mini）の結果は効果量とCIで解釈し、p値のみで「改善」と主張しない。
- 劣化判定は「上側CI < 0」、改善主張は「下側CI > 0」と方向別に定義し、片側95%分位点を使う。
- 結果には標本数、除外件数（no-answer等）、CI、効果量、補正方法を併記する。

### 4.2 K値

`K = 1, 3, 5, 10` を記録する。Skillルーティングは `K = 1` を正式、`K = 3` を参考とする。

### 4.3 合格基準（暫定、ベースライン後に確定）

| 指標 | P0-mini | 最終800 |
| --- | --- | --- |
| Unauthorized Retrieval Rate | 0 | 0 |
| Invalid Knowledge Retrieval Rate | 0 | 0 |
| Revoked Knowledge Retrieval Rate | 0 | 0 |
| Hit Rate@5（全体） | ベースラインB2（BM25のみ）比+10pt以上（暫定）かつ信頼区間下限>0 | 事前登録値 |
| MRR（全体） | ベースラインB2比+0.05以上（暫定）かつ信頼区間下限>0 | 事前登録値 |
| No-answer Accuracy | balanced accuracy ≥0.8、感度・特異度 各≥0.7（暫定） | 事前登録値 |
| False Positive Rate | ≤0.1（暫定） | 事前登録値 |
| Skill Routing Accuracy@1 | ≥0.7（暫定） | 事前登録値 |
| Duplicate Retrieval Rate | ≤0.1（暫定） | 事前登録値 |
| p95 レイテンシ | 性能仕様に準拠 | 性能仕様に準拠 |

- RB-020: 上記の「暫定」は仮置きであり、実測後に `docs/evaluation/recallbench.md` の改訂で確定する。全カテゴリで非劣化（各カテゴリの指標がベースラインを下回らない）を合格の追加条件とする。
- 失敗条件: 権限違反>0、失効混入>0、無効知識混入>0、クラッシュ、再現不能、指標の計測不能。

## 5. 比較対象と条件

| # | 構成 | 説明 |
| --- | --- | --- |
| B0 | 検索なし | 常に空/全文を返す |
| B1 | 単純キーワード | 空白分割 + AND |
| B2 | BM25のみ | FTS5 unicode61（日本語は事前分割） |
| B3 | N-gramのみ | trigram FTS5 |
| B4 | Feature Hashingのみ | 第3.3節相当 |
| B5 | repo-lessons検索方式 | 独立環境で実行（trigram + 短語instr + 任意Feature Hashing + RRF） |
| B6 | Embeddingのみ | multilingual-e5-small（P1）
| B7 | ハイブリッド | RRF |
| B8 | ハイブリッド + 再ランキング | ヒューリスティック
| B9 | SchneeLearning完全 | 辞書・MMR・有効性・予算を含む |

- RB-030: 同一コーパス、同一ケース、同一K、同一マシン、同一ウォームアップで比較する。ベースラインは B2（BM25のみ）を正式基準とし、他の比較対象は参考値とする。
- RB-031: repo-lessons等のOSSは製品に内包せず、評価環境で独立して実行する。バージョン/コミットSHAを記録する。
- RB-032: Embedding系（B6〜B9の一部）はP1以降。P0ではB0〜B5、B9（Embeddingなし）を比較する。
- RB-033: 各構成のパラメータはdevの調整用データで調整し、検証用で確認し、testでは固定する。調整履歴を記録し、検証用の結果を見て調整を繰り返さない。P0-miniでは校正を行わず初期固定値を用い、smoke（権限・失効・完全一致・決定性）のみを評価する。重み・閾値の正式な校正は800件の最終データセットで行う。

### 5.1 B5（repo-lessons 方式）の独立実行手順

RB-031 に従い、B5 は製品へ内包せず評価環境で独立して実行する。

1. 対象OSSを別ディレクトリ（評価専用の worktree）へ取得し、`git rev-parse HEAD` でコミットSHAを記録する。
2. 同一コーパス・同一ケース・同一K（既定10）で実行する。P0-mini は `src/eval/p0-mini.ts` の `P0_MINI_CORPUS` / `P0_MINI_CASES` を JSON へ書き出して渡す。
3. 出力は文書IDの順位リストに正規化し、`runBaselineSuite` の `extraBaselines`（`BaselineSpec`）として同じ指標計算に流す。no-answer 判定を実装が持つ場合は `BaselineRanking.noAnswer` として返し、持たない場合は空結果から推定される（B2 基準と同じ扱い）。文書IDはケースのスコープ内の候補に限定される。
4. 結果には OSS名・バージョン/SHA・実行コマンド・環境情報を記録し、製品リポジトリには結果レポートのみを置く（ソースは取り込まない）。

## 6. 性能検証

コーパス規模: **100 / 1,000 / 10,000 / 100,000**、必要に応じて **1,000,000**。

|シナリオ|内容|
| --- | --- |
| 単一クエリ | ウォーム/コールド、p50/p95/p99 |
| 並列検索 | 同時 1/4/10/32 |
| 学習によるインデックス更新中の検索 | 書込トランザクションと並行 |
| 複数セッション | 10セッション相当の書込+検索 |
| オフライン | ネットワーク遮断で全P0機能 |
| 低メモリー | コンテナ等でメモリ上限を設けて実行 |

- RB-040: 10,000件・p95 200ms以内は**暫定目標**。参照ハードウェアの最低ラインは未決であり、確定までは全結果を「未検証の暫定値」として扱い、環境非依存の相対比較を併記する。実測に基づき正式SLOを決定する。
- RB-041: コールドスタート（インデックス未構築・OSキャッシュなし）を別途記録する。
- RB-042: 測定スクリプトは同一リポジトリで管理し、結果JSONと環境情報を保存する。

## 7. 実行と報告

CLI（予定）:

```sh
schnee bench recall --suite p0-mini --config bench/recall.p0.json --out results/
schnee bench recall --suite full --split test --out results/
```

- RB-050: 結果はJSON（機械可読）とMarkdown（要約）で保存する。
- RB-051: 1行サマリーに、指標、設定ハッシュ、データセットハッシュ、環境を記録する。
- RB-052: 失敗したケースの一覧（ID、クエリ、期待、実際、理由）を出力する。
- RB-053: 評価結果はGitに任意で保存し、`docs/evaluation/` から参照する。

## 8. 受入条件

| ID | 条件 |
| --- | --- |
| RB-AC-01 | 8カテゴリのスキーマ検証が通る。 |
| RB-AC-02 | 同一設定・同一データで順位が決定的。 |
| RB-AC-03 | 権限違反・失効混入・無効知識（superseded/expired/quarantined）混入を検出して失敗させる。 |
| RB-AC-04 | dev/testが物理的に分離され、testの内容が実装タスクに混入しない。 |
| RB-AC-05 | 全指標と環境情報が結果JSONに含まれる。 |
| RB-AC-06 | P0-miniが5分以内に実行できる（smoke）。 |

## 9. 未決事項

- 800件の具体データ作成と難易度配分。
- 合格基準の最終値（初回ベースライン後）。
- 日本語トークナイザの比較結果の反映。
- Embedding導入後の `ja-en`/`en-ja` の期待値。
