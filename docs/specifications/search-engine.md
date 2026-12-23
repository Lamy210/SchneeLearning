# 検索エンジン仕様（SchneeRecall）

| 項目 | 値 |
| --- | --- |
| Status | Proposed |
| Version | 0.1 |
| Date | 2026-12-17 |
| Related | ADR-0016, ADR-0017, ADR-0018, ADR-0019, ADR-0020, ADR-0021 |
| Requirements | SRCH-001〜SRCH-0xx |

## 1. 目的

知識、経験、Skill、設計判断、過去セッションを横断検索する共通エンジン。日本語・英語・混在クエリに対し、Embeddingなしでも基本検索が成立し、Embedding導入時は言語横断の意味検索を強化する。

**原則**: 完全一致・全文検索・ベクトル検索のスコアを無条件に直接加算しない。各方式は順位付きリストを返し、順位融合（RRF）で統合する。

## 2. 検索対象

| ID | 種別 | 例 | 主なインデックス列 |
| --- | --- | --- | --- |
| SRCH-T-01 | Lesson | 再発防止の教訓 | title, statement, tags |
| SRCH-T-02 | Skill | SKILL.mdメタデータ・本文 | name, description, appliesWhen |
| SRCH-T-03 | Fact | 確認済み事実 | statement, evidence |
| SRCH-T-04 | Decision | 設計判断 | title, decision, context |
| SRCH-T-05 | Preference | 継続的な好み | statement |
| SRCH-T-06 | Negative Knowledge | 避ける手法 | statement |
| SRCH-T-07 | Session | スナップショット・履歴 | task, decisions, openTasks |
| SRCH-T-08 | Gitコミット | SHA, message, paths | sha, message, files |
| SRCH-T-09 | PR・レビュー | タイトル、本文、コメント | title, body, path |
| SRCH-T-10 | エラー履歴 | 診断ID、メッセージ、スタック | code, ruleId, message |
| SRCH-T-11 | テスト結果 | テスト名、失敗理由 | name, message |
| SRCH-T-12 | コード情報 | パス、シンボル、差分片 | path, symbol, snippet |

- SRCH-001: すべての対象は共通の `SearchDocument`（id, kind, scope, text, metadata, validity）へ射影して検索する。
- SRCH-002: 検索結果は元レコードへの参照を返し、射影を正本としない。
- SRCH-003: 機密区分 D2/D3 のフィールドは、検索インデックス作成前にポリシーに従いマスク or 除外する。

## 3. 検索方式（ハイブリッド）

### 3.1 アーム構成

| アーム | 実装 | 対象 | P0/P1 |
| --- | --- | --- | --- |
| `exact` | SQLiteの通常インデックス（B-tree）による完全一致 | 識別子、パス、ルールID、エラーコード、SHA、Skill ID、知識ID | P0 |
| `bm25` | FTS5（`unicode61`、日本語は事前分割テキスト列） | 自然言語 | P0 |
| `trigram` | FTS5（`trigram`） | 日本語、部分一致、コード片 | P0 |
| `instr` | 部分一致走査（他アームが 0 件のときのみ） | 3文字未満のトークン | P0 |
| `feature` | Feature Hashing + コサイン類似度（線形スキャン） | 表記揺れ、短クエリ、語彙外、テキスト近似 | P0 |
| `dictionary` | 用語辞書によるクエリ拡張（JA↔EN） | 技術用語、略語 | P0 |
| `dense` | multilingual-e5-small（Transformers.js）384次元 | 言語横断の意味検索 | P1 |
| `metadata` | スコープ、種別、期間、状態、ファイル、タグ | 絞り込み | P0 |

- SRCH-010: P0では `dense` なしで `exact + bm25 + trigram + feature + dictionary` が動作しなければならない。
- SRCH-011: 各アームは `(documentId, rank, score?, arm)` を返す。アーム間で生スコアを比較しない。
- SRCH-012: アームの失敗は検索全体を失敗させない（部分成功を返し、欠落アームを `degraded` として記録）。
- SRCH-013: インデックスはGit正本から決定的に再構築できる。

### 3.2 FTS5スキーマ方針

- `bm25` 用: 通常テキスト（原文）+ 日本語セグメント列（空白区切り）+ 正規化列。`tokenize='unicode61 remove_diacritics 2'`。
- `trigram` 用: 正規化済み原文。`tokenize='trigram'`。3文字未満のトークンはtrigramアームでは扱えず、`exact`/`feature`/`instr` で補完する。
- 列ごとの重み（`bm25(table, w_title, w_statement, w_tags, ...)`）を設定可能にする。
- FTS5は外部コンテンツテーブルではなく、明示同期する通常テーブルとして管理し、再構築を単純にする。

### 3.3 Feature Hashing

- 次元数 2048（既定、設定可）。符号付きハッシュ: `bucket = digest.readUInt32LE(0) % dims`、`sign = (digest[4] & 1) ? -1 : 1`（SHA-256のダイジェストに対して）。
- 特徴: `word:<token>` 重み2、`char2:<...>` 重み1、`char3:<...>` 重み1（NFKC + lowercase後）。
- コーパスの文書頻度から IDF を計算し、L2正規化する。
- 言語非依存の文字N-gramを含むため、日英混在の表記近似に寄与するが、**意味の翻訳は行わない**。
- スキャンは全件（100k件で約2048×N回の積和）。性能が問題になった場合のみ索引化（P2）する。
- IDF は索引構築時のコーパスから計算し `indexVersion` とともに保存する。差分更新ではIDFを変えず、再構築時のみ再計算する（決定性と再構築可能性を保つ）。

### 3.4 辞書拡張

- 形式: YAML（`terms: [{ canonical, ja[], en[], abbreviations[], doNotTranslate }]`）。
- クエリ中の一致語を、重み付きの代替語（OR群）へ展開する。展開は `dictionary` アームと、`bm25` クエリの任意の拡張に使うが、元クエリを消さない。
- `doNotTranslate` 用語（例: `SQLite`, `MCP`, `Biome`）は分割・翻訳しない。
- 辞書はGit管理し、変更はレビュー対象とする。

### 3.5 Embedding（P1）

- モデル: `multilingual-e5-small`（384次元、Transformers.js、ONNX）。
- プレフィックス: クエリは `query: `、文書は `passage: `（e5系の推奨形式）。
- 保存: ベクトルはSQLite BLOB（Float32）または `sqlite-vec` 仮想テーブル（導入可能な場合）。既定は正確なコサインスキャン（100k件まで）。文書が複数チャンクを持つ場合、文書スコアはチャンクの最大コサインを既定とする。
- モデル未導入・読込失敗・メモリ不足時は `dense` を無効化し、他アームで継続する。
- ベクトルは知識の `contentHash` に紐づけ、内容変更で無効化する。

## 4. 日本語・英語対応

### 4.1 テキスト表現モデル

```ts
interface TextRecord {
  original: string;            // 原文。コード/識別子/パス/診断IDは常に保持
  normalized: string;          // NFKC + case fold（自然言語向け）
  language: "ja" | "en" | "mixed" | "unknown";
  spans: { start: number; end: number; lang: "ja" | "en" | "other" }[]; // 混在時の区間言語。offsetはoriginalのUTF-16コード単位
  segments: string[];          // 日本語: Intl.Segmenter(word) / 英語: 単語分割
  translations: {
    lang: "ja" | "en";
    text: string;
    provenance: "human" | "dictionary" | "llm";
    confidence: number;
    createdAt: string;
  }[];
  aliases: string[];           // 辞書由来の別名
  termRefs: string[];          // 技術用語辞書のID
}
```

- SRCH-020: 原文を常に保存し、正規化・翻訳は派生データとして別フィールドに持つ。
- SRCH-021: コード、識別子、パス、診断IDは原文のまま `exact` インデックスの対象とし、NFKC以外の変換で破壊しない。バッククォートやコードフェンス内の文字列は自然言語正規化の対象外とする。
- SRCH-022: Unicode正規化は比較用にNFKCを用い、全角・半角、結合文字を吸収する。原文は保持する。
- SRCH-023: 日本語の分割は `Intl.Segmenter("ja", { granularity: "word" })` を第一候補とし、`isWordLike` を尊重する。利用不可の環境では文字bigramへフォールバックする。
- SRCH-024: 英語は単語境界（Unicode property escapes）で分割し、CamelCaseとsnake_caseは「原文の完全形」と「分割形」の両方を登録する（例: `getUserId` → `getUserId`, `get`, `User`, `Id`）。
- SRCH-025: エラーコード（`TS2345`, `E_NOENT`, `SQLITE_BUSY`）は大文字小文字を保持した完全一致候補を優先し、lowercaseも併記する。
- SRCH-026: 翻訳は原文を置換せず、出所（human/dictionary/llm）と信頼度を保持する。翻訳によって適用範囲・権限・意味を変更しない。翻訳は承認の根拠にできない。

### 4.2 言語対応マトリクス

| クエリ→対象 | Embeddingなし（P0） | Embeddingあり（P1） |
| --- | --- | --- |
| JA→JA | ○（trigram + 分割 + N-gram） | ○ |
| EN→EN | ○（BM25 + N-gram） | ○ |
| JA→EN | △（辞書・英字alias・コード識別子のみ） | ○（意味一致: Recall Δ +1.0, MRR Δ +0.20） |
| EN→JA | △（辞書のみ） | ○（意味一致: Recall Δ +1.0, MRR Δ +0.14） |
| 混在 | ○（各アーム併用） | ○ |
| 技術略語・CamelCase・snake_case | ○（原文+分割形） | ○ |
| エラーコード | ○（exact優先） | ○ |

`△` は「辞書に登録された語、または共通のコード識別子に限り一致する」ことを意味する。UIとドキュメントは、Embeddingなしで意味的な日英横断が限定的であることを明示する。

Embeddingありの列は、P0-mini データセットでの `compareDenseArms` 実測値（2026-12-21）に基づく。言語横断カテゴリ（ja-en, en-ja）では Embedding なしでヒットしなかったクエリが、ありでは正解ドキュメントを1位に返した（Recall@K +1.0）。全体指標も改善（Recall@K +0.20, MRR +0.03, nDCG@K +0.07）。ただし P0-mini は各カテゴリ n=1 のスモークテストであり、統計的に有意な精度確定には800件の full suite での検証が必要（RB-033）。コスト: RSS +685MB, p95 Latency +1ms。

## 5. 検索時の制御

パイプライン順: クエリ受付 → 正規化 → クエリ解析 → **権限・スコープ解決** → 候補生成 → フィルタ → RRF融合 → 再ランキング → MMR → 重複・矛盾排除 → **有効性再確認** → トークン予算 → 根拠付き結果。

| ID | 要件 |
| --- | --- |
| SRCH-030 | 現在のタスクを、セッションID、作業ディレクトリ、直近プロンプト、対象ファイルから識別し、検索スコープとクエリ拡張に使う。不明なら最小スコープで検索する。 |
| SRCH-031 | 適用可能なスコープを、個人・組織・リポジトリ・コンポーネントの階層から決定する。認可されていないスコープは**検索条件段階で**除外し、表示時にだけ隠さない。 |
| SRCH-032 | 候補抽出は各アームから必要十分な数（既定: 最終件数の3倍、上限100）を取得する。 |
| SRCH-033 | 有効性確認: `status = active`、`supersededBy = null`、有効な `RevocationRecord` が存在しない、`expiresAt > now`、参照先Skillが `Active` であることを検証する。 |
| SRCH-034 | ランキングはRRF（第6節）で統合し、アームの生スコアを加算しない。 |
| SRCH-035 | 重複排除は `contentHash` と近似重複（MinHash）で行い、同一知識の派生版は最新のみ返す。 |
| SRCH-036 | 矛盾排除: 同一スコープで有効な競合があり解決不能な場合、両方を返さず `needsReview` フラグ付きで最上位のみ返すか、除外する（ポリシーで選択）。 |
| SRCH-037 | トークン予算（既定: 注入2000トークン、MCP応答8000トークン、設定可）を超える場合、スコア順に切り詰め、切り詰めた事実を返す。 |
| SRCH-038 | 無関連結果の拒否: アーム別に校正・固定した閾値を上回る一致証拠が1つもない場合、または最上位の一致種別が無関係と判定された場合に `noAnswer` を返し、空の文脈を注入しない。RRFの絶対スコアを閾値に使わない。denseが有効な場合はdense類似度も一致証拠として数える。 |
| SRCH-039 | 各結果に検索根拠（マッチしたアーム、語、フィールド、スコア順位）を付与する。 |
| SRCH-040 | Skillルーティング: タスクに適用可能なSkillを `appliesWhen` / `notAppliesWhen` と照合し、状態 `Active`・権限・競合なしを確認して順位付けする。 |
| SRCH-041 | 検索結果の利用（注入、参照、Skillロード、適用後の成否）をプライバシーに配慮して記録し、効果測定に使う。 |
| SRCH-042 | 無効化知識、失効Skill、許可されていない組織の知識は、結果・文脈・キャッシュ・スナップショットからも混入させない。失効は常にキャッシュより優先する。 |
| SRCH-043 | 検索インデックスのエントリは、元レコードのスコープ・状態を複製し、フィルタをインデックス段階で適用できるようにする。 |

### 5.1 権限の信頼境界

- 認可は「表示時」ではなく「候補生成前」と「注入前」の二点で行う。
- インデックスに他組織のデータが物理的に混入する場合（共有DB等）、必ず `org_id` フィルタを強制し、クエリビルダーで省略不可能にする。
- 認可違反はエラーとして記録し、`Unauthorized Retrieval Rate` の指標で評価する。

### 5.2 クエリ種別ルーティング（例）

| クエリ例 | 優先アーム | 備考 |
| --- | --- | --- |
| `TS2322`, `SQLITE_BUSY` | exact | 完全一致を先頭 |
| `noExplicitAny`, rule id | exact + bm25 | 識別子 |
| 「前回のレビューで何を指摘された？」 | metadata（session/review）+ bm25 | 時系列フィルタ |
| 「SQLiteの排他制御について」 | bm25 + dictionary + feature | 自然言語 |
| 「このタスクに適切なSkillは？」 | metadata（skill）+ appliesWhen | 権限・状態を先に |
| 「なぜこの実装は禁止なの？」 | exact（decision/constraint）+ bm25 | ADR・根拠 |
| 日本語クエリ→英語知識 | dictionary（P0）+ dense（P1） | 対応マトリクスに従う |

ルーティングはアームを**無効化しない**（必要なら候補上限と重みを変える）。すべてのクエリで権限・有効性フィルタは同一に適用する。

## 6. ランキング統合

### 6.1 RRF

```
score(d) = Σ_arm  w_arm / (k + rank_arm(d))
k = 60（既定）
```

| アーム | 初期重み（暫定） | 根拠 |
| --- | --- | --- |
| bm25 | 1.0 | 汎用の基準 |
| trigram | 0.8 | CJK・部分一致、ノイズあり |
| instr | 0.5 | 短語のフォールバック、弱い証拠 |
| feature | 0.6 | 近似、意味なし |
| dictionary | 0.6 | 拡張は弱め |
| dense（P1） | 1.0 | 意味一致、言語で重みを調整 |

- 重みは**初期値**であり、RecallBenchの開発用データセットで調整し、最終テストで検証する。過適合を避けるため、重みの変更は変更履歴と評価結果を伴う。P0-miniでは校正せず初期値を固定し、smoke評価のみ行う。
- `exact` はRRFのアームではなく、優先ティアとして融合順の前に配置する。同一ティア内はRRFスコアで順位付けし、同点は完全一致順位で解決する。RRF重みを持たず、生スコアを加算しない。
- `spans` の offset は `original` の UTF-16 コード単位を基準とする。NFKCにより文字数が変わる場合は、正規化前後の対応写像を保持する。
- 正規化スコアを表示用に併記してよいが、融合には使わない。

### 6.2 再ランキング

P0は決定的ヒューリスティック（学習可能パラメータなし）:

- タイトル一致、完全一致、スコープの近さ（component > repo > org）、鮮度、Skillの成功率、未検証フラグの減点。
- リスト内の相対順位のみを変更し、RRFスコアを再計算しない。

P2で検討: cross-encoder（小さな多言語モデル）による再ランキング。導入時は評価で優越性を確認する。

### 6.3 MMR（多様性）

```
MMR = λ · relevance(d) − (1 − λ) · max_{s ∈ S} similarity(d, s)
λ = 0.7（既定）
```

- 類似度はFeature Hashingのコサイン（Embeddingがある場合は意味類似度）。
- relevance はMMR適用前に候補リスト内で [0,1] へmin-max正規化する。similarity も `(1 + cos) / 2` で [0,1] へ写像する（符号付きFeature Hashingでは負値があり得るため）。λ はdevで校正する。
- 同一 `kind` が上位を占めすぎる場合に有効。件数が少ない場合はスキップ。

### 6.4 閾値調整

- 閾値はアームごとのスケール不変な証拠（例: BM25のクエリ内順位、コサイン閾値、完全一致の有無）と「最上位アームの一致種別」で決定する。融合後のRRFスコアは判定に使わない。閾値はdevで校正し、testで凍結する。
- 調整は開発用データセットで行い、パラメータを固定して最終テストに適用する。

実装（暫定、未校正）: 最上位ヒットが強いアーム（完全一致、BM25、Feature、類似度の床を適用した Dense）で支えられていない場合は `noAnswer` とし、空の文脈を返す。trigram の部分一致のみは弱い証拠として扱い、未知のアームも弱い側に倒す。床のない Dense は全文書に順位を与えるため証拠とみなさず、最上位の判定でも飛ばす。

## 7. 保存と更新

- インデックスは `.schnee/local/schnee.db` 内（FTS5テーブル、メタデータテーブル、P0のFeature Hashingベクトル `doc_features`（id, vector, dims, idfVersion, contentHash）、P1の任意のベクトルBLOB `doc_vectors`）。
- 更新は知識の内容ハッシュ単位で差分反映する。削除・失効はインデックスから除去 or `valid=0` 更新を5分以内に行う（既定）。
- 障害時は全再構築。インデックスは正本ではない。

## 8. 性能とSLO

| ID | 暫定目標（実測で確定） |
| --- | --- |
| SRCH-NFR-01 | 10,000 documents、ウォーム、単一クエリ、p95 ≤ 200ms（exact+bm25+trigram+feature）。 |
| SRCH-NFR-02 | 100,000 documents、p95 ≤ 500ms（暫定）。 |
| SRCH-NFR-03 | ホットパス（フック内注入）は p95 ≤ 100ms を目標に、2秒でハードタイムアウトし縮退する。 |
| SRCH-NFR-04 | インデックス容量は元テキストの3倍以内を目標（FTS5+メタデータ、ベクトル除く）。 |
| SRCH-NFR-05 | 並列10クエリでエラーなし、p95劣化は2倍以内（暫定）。 |

測定は `docs/evaluation/performance-evaluation.md`。

## 9. 受入条件

| ID | 条件 |
| --- | --- |
| SRCH-AC-01 | Embedding未導入で日英8分類の縮小RecallBenchが実行できる。 |
| SRCH-AC-02 | 失効・無効・権限外の知識が1件も返らない（セキュリティケース）。 |
| SRCH-AC-03 | 完全一致クエリ（エラーコード、パス、ルールID）が1位に返る。 |
| SRCH-AC-04 | 全角/半角、大文字小文字、CamelCase/snake_caseの表記揺れで同一対象に到達する。 |
| SRCH-AC-05 | 同一クエリで順位が決定的（乱数シード固定、同一設定・同一データ）。 |
| SRCH-AC-06 | アーム障害時も部分結果を返し、`degraded` を報告する。 |
| SRCH-AC-07 | トークン予算超過時、切り詰めと根拠が返る。 |

## 10. 未決事項

- FTS5の日本語分割方式（事前分割 vs trigram主体）の最終重み配分。
- Feature Hashingの次元数（1024/2048/4096）と重み。
- Embeddingモデルの最終選定（`docs/research/technology-selection.md`）。
- ベクトル索引の実装（正確スキャン vs `sqlite-vec`）の導入閾値。
- no-answer閾値の決定方法。
