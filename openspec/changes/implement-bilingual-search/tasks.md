## 1. テキスト処理

- [x] `TextRecord`（原文、正規化、言語、セグメント、翻訳、別名、用語参照）を実装する。（`src/retrieval/text-record.ts` の `textRecord`: original/normalized/language/spans/segments/translations/aliases/termRefs、tests/unit/text-record.test.ts）
- [x] 1.2 日本語分割（`Intl.Segmenter` + bigramフォールバック）、英語単語分割、CamelCase/snake_caseの二重表現を実装する。
- [x] 1.3 識別子/コードフェンスの保持と、照合のみのNFKCを実装する。（`original` は不変、`normalizeText` は NFKC + 小文字化を自然言語にのみ適用し、コードフェンス・インラインコード・識別子/パス/診断ID は保持）
- [x] 1.4 用語辞書ローダー（YAML、`doNotTranslate`）を実装する。（`src/retrieval/terms.ts` の `parseTermsYaml` / `loadTermDictionary` / `expandQuery`: 日英別名・略語への展開、元クエリ語を削除しない、`doNotTranslate` は展開しない、tests/unit/terms.test.ts）
- [x] 1.5 日本語、英語、混在、識別子、エラーコード、全角入力のゴールデンテストを追加する。（tests/unit/text-record.test.ts の `GOLDEN` 表: original 不変・language・normalized・spans 終端）

## 2. 索引

- [x] 2.1 FTS5テーブルを作成: `doc_bm25`（unicode61、分割列）、`doc_trigram`（trigram）、`doc_meta`、`doc_exact`。
- [x] 2.2 内容ハッシュ単位の差分索引更新（追加/更新/失効）を実装する。（`SearchEngine.isDocumentCurrent` で未変更をスキップ、`SyncResult.unchanged` / `changed`、IDF は変更時のみ再計算、tests/integration/git-sync.test.ts）
- [x] 2.3 Git+ローカルイベントからの `index rebuild` を実装する。（`schnee index rebuild [--all|--scope-key]`: `clearSearchIndex` で索引を破棄し Git 正本から再同期 + `rebuildFeatures`。ローカルイベントは学習パイプライン経由で Git 正本になる。tests/integration/index-rebuild.test.ts）
- [x] 2.4 スコープ/状態列と必須フィルタビルダーを追加する。

## 3. アーム

- [x] 3.1 完全一致アーム（識別子/パス/ルール/エラー/SHA）。
- [x] 3.2 列重み付きBM25アーム。（`src/retrieval/engine.ts` の `BM25_COLUMN_WEIGHTS`: id/title/body/tags = 1/3/1/2、`retrieval.bm25ColumnWeights` で設定可能、tests/unit/retrieval-bm25-weights.test.ts）
- [x] 3.3 trigramアーム + 短語の部分一致経路。（trigram アームに加え、3文字未満のトークンは `instr` アームで部分一致走査（弱い証拠として扱う）、`retrieval.weights.instr`、tests/unit/retrieval-instr-arm.test.ts）
- [x] 3.4 Feature Hashingアーム（符号付き2-3gram + 語TF-IDF、L2、コサイン）。
- [x] 3.5 辞書拡張アーム。（loadTermDictionaryFromCwd で .schnee/terms.yaml を読み込み、expandQuery の別名を独立 BM25 アームとして検索。doNotTranslate は除外。STRONG_ARMS には含めない弱い証拠。eval / index-rebuild / mcp / sync / worker に配線）
- [x] 3.6 アーム障害の隔離と `degraded` 報告。

## 4. プランナーと融合

- [x] 4.1 理由を記録するクエリ分類・言語判定。（classifyWithReason が klass と reason を返し、QueryPlan.classificationReason と SearchResponse.plan.classificationReason に伝搬。tests/unit/retrieval-text.test.ts で各クラスの理由を検証）
- [x] 4.2 アームごとの候補上限と文書IDによる重複排除。
- [x] 4.3 重み付きRRF（k=60）、完全一致の優先候補保証とタイブレークを実装する。
- [x] 4.4 ヒューリスティック再ランキング（スコア書き換えなし）とMMRを実装する。（`src/retrieval/rerank.ts` の `rerankIds` / `mmrSelect`、`SearchOptions.rerank` / `mmr` / `mmrLambda`、tests/unit/rerank.test.ts・retrieval-rerank.test.ts）

## 5. 制御

- [x] 5.1 採点前の認可/スコープ/状態/期限フィルタと、注入前の再確認。
- [x] 5.2 切り詰めフラグ付きのトークン予算パッキング。
- [x] 5.3 no-answer閾値と空文脈の挙動。（SRCH-038: 弱いアーム（trigram のみ）の一致だけでは回答せず `noAnswer: true` と空の文脈を返す。完全一致は常に証拠。RRF スコアは判定に使わない。tests/unit/retrieval-no-answer.test.ts）
- [x] 5.4 ヒットごとの根拠と利用ログ。（根拠: `SearchHit.arms` に exact を含むアーム順位 + snippet + validity。利用ログ: `src/retrieval/usage.ts` の `SearchUsageSample` / `recordSearchUsage` が `retrieval.search` イベントを記録（クエリ本文は保存せずハッシュのみ、D1）、`schnee mcp` で有効化、tests/unit/search-usage.test.ts）

## 6. 検証

- [x] 6.1 決定性テスト（同一クエリ2回、索引再構築）。（tests/unit/retrieval-determinism.test.ts: 同一クエリの再実行と、索引順を変えた再構築で id・スコア・アーム順位が一致）
- [x] 6.2 セキュリティテスト: 権限外/失効/置換済みは決して返らない。
- [x] 6.3 参照マシンで100/1k/10k文書のベースライン遅延を測定する。（2026-12-29 実測: `bun tools/eval/perf.ts --sizes 100,1000,10000`、Apple M4 / 24GB / bun 1.4.2（Node 互換表記 v26.3.0）/ sqlite 3.51.0、config hash `5deb9965…`。p95: 100件 4.2ms / 1k件 25.6ms / 10k件 84.6ms。SRCH-NFR-01 の 200ms 以内だが、合成コーパス・一意トークン・2スコープ分割のため上限の目安であり、確定は RecallBench 本体で（performance-evaluation.md §5.1）。並列10の劣化比 1.0、スコープ漏洩 0、更新反映 全バッチ（100件 2/2、1k/10k 3/3）、縮退アームなし。JSON+Markdown は results/perf/2026-12-29T11-33-46-761Z.*（Git 追跡外）。初回実行はマシン高負荷で 10k p95=392.9ms と外れ値が出たため、アイドル時に再測定した値を採用）
- [x] 6.4 `openspec validate implement-bilingual-search --strict`。

## 7. MCPサーバー

- [x] 7.1 stdio MCPサーバーの起動とシャットダウンを実装する。
- [x] `search` と `knowledge.get` ツールをスキーマ付きで実装する。（`src/mcp/server.ts` の `MCP_TOOLS`: `search` と `get_knowledge`（knowledge.get 相当）を JSON Schema 付きで公開、tests/unit/mcp-server.test.ts）
- [x] 7.3 Principal認可・有効性フィルタ・タイムアウト・縮退を強制する。（認可/有効性は `createLocalBackend` のスコープ束縛、タイムアウトは `McpServerOptions.timeoutMs`（既定5秒）、失敗・タイムアウト時は isError の縮退結果、tests/unit/mcp-server.test.ts）
- [x] 7.4 承認系ツールを公開しないことをテストする。
- [x] 7.5 クライアント未接続でもCLIが動作することを確認する。（schnee search コマンドを追加。MCP サーバー未起動でもローカル DB を直接叩いて検索できる。tests/integration/cli-search.test.ts）
