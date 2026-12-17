# 技術選定

| 項目 | 値 |
| --- | --- |
| Status | Accepted（確定方針）/ Proposed（個別選定） |
| 確認日 | 2026-12-17 |
| 方法 | npmレジストリのメタデータ取得（`npm view`）、Node 24.18.0 / Bun 1.4.2 のローカル実行、組込SQLite 3.53.1 でのFTS5動作確認、公式ドキュメント参照 |
| Related | ADR-0001, ADR-0002, ADR-0005, ADR-0016〜ADR-0020 |

## 1. 方針

- 確定済み: TypeScript、Node.js 24 LTS / Bun 候補、Biome、Lefthook、SQLite/FTS5/Git、Agent Skills、MCP TS SDK、OpenSpec、ADR、Intl.Segmenter、Transformers.js、multilingual-e5-small、Honoは必要時。
- それ以外は無条件採用せず、代替と比較して決める。
- Python、外部DB、専用ベクトルDB、クラウドサービスを初期必須依存にしない。
- 初期の意思決定は可逆性を重視し、ポート/アダプターで差し替え可能にする。

## 2. 実行環境: Node.js と Bun

| 基準 | Node.js 24 LTS | Bun 1.4.2 | Deno |
| --- | --- | --- | --- |
| 配布互換 | 最も広い | 高いが独自APIあり | npm互換は限定的 |
| 組込SQLite | `node:sqlite`（ローカル確認: 3.53.1, FTS5 trigram可） | `bun:sqlite` | 未確認 |
| 速度 | 標準 | 高速（インストール・テスト） | 高速 |
| 成熟度 | 高 | 中〜高 | 中 |
| エコシステム | 最大 | Node互換 | Node互換は部分 |

**決定（ADR-0002）**: 製品のサポートランタイムは Node.js 24 LTS。Bun は開発（インストール、スクリプト、テスト実行の高速化）および任意の実行環境としてサポートする。SQLite・テスト・ビルドはランタイム差異をアダプター/設定で吸収する。

## 3. SQLiteドライバー（3案以上）

| 基準 | `node:sqlite`（組込） | `better-sqlite3` 13.2.0 | `bun:sqlite` | `@libsql/client` |
| --- | --- | --- | --- | --- |
| ライセンス | Node本体（MIT） | MIT | Bun本体（MIT） | MIT（未確認） |
| ネイティブビルド | 不要 | 必要（prebuiltあり） | 不要 | 不要（Rustクライアント） |
| FTS5 | ローカルで動作確認 | 対応 | 対応 | 未確認 |
| loadExtension | 対応（`allowExtension`） | 対応 | 対応 | 不要 |
| API | 同期 `DatabaseSync` | 同期 | 同期 | 非同期 |
| 成熟度 | Node 24.15以降 Stability 1.2（Release Candidate）。フラグ不要 | 非常に高い | Bun依存 | クラウド/レプリカ用途 |
| 移植性 | Node/（Bun対応未確認） | Node | Bun専用 | どこでも |
| リスク | API変更、実験的扱い | ABI更新、ビルド | ランタイム固定 | 外部サービス前提 |

**決定（ADR-0005, Proposed）**: `SqliteDriver` ポートを定義し、P0の既定は `node:sqlite`（追加ネイティブ依存ゼロ、FTS5確認済み）。Bun実行時は `bun:sqlite`。性能・機能不足が実測で判明した場合は `better-sqlite3` を代替として採用する（適合テストで同一挙動を保証）。`@libsql/client` は初期不採用。

**確認済み（2026-12-17, Node公式ドキュメント）**: `node:sqlite` は Node 24.15.0 以降 Stability 1.2（Release Candidate）で、`--experimental-sqlite` フラグは不要。`DatabaseSync` の API は変わりうるため Node バージョンを固定する。

**未確認**: Bun の `node:sqlite` 互換、`better-sqlite3` の Bun 対応。

## 4. 検索インデックス（3案以上）

| 基準 | SQLite FTS5 + 通常索引（採用） | 自作転置インデックス（TS） | Embeddingのみ | 外部検索エンジン |
| --- | --- | --- | --- | --- |
| 依存 | SQLiteのみ | 自前実装 | Embeddingモデル必須 | 追加プロセス/サービス |
| BM25 | ○ | 要実装 | × | ○ |
| 完全一致 | ○（B-tree） | 要実装 | × | ○ |
| 日本語 | trigram + 事前分割 | 任意 | 意味次元のみ | トークナイザ次第 |
| トランザクション/整合性 | ○ | 自前 | 別 | 別プロセス |
| 運用コスト | 最小 | 中（保守負担） | 中〜高 | 高 |
| 成熟度 | 高 | 低 | 中 | 高 |

**決定（ADR-0016/0017, Proposed）**: FTS5を中核に、完全一致（通常索引）・trigram・Feature Hashing・辞書を組み合わせる。EmbeddingはP1の追加アーム。外部検索エンジンは不採用。自作転置インデックスは不採用（保守負担が利点を上回る）。

## 5. 日本語トークナイズ（3案以上）

| 基準 | Intl.Segmenter（採用） | kuromoji | TinySegmenter | 文字N-gramのみ |
| --- | --- | --- | --- | --- |
| 依存 | 0（標準） | 重い（辞書・JS移植） | 小さい | 0 |
| 精度 | 中〜高（ICU辞書） | 高（形態素） | 中 | 中（部分一致） |
| 速度 | 高速 | 中 | 高速 | 高速 |
| メンテ | Node標準 | 低〜中 | 低 | - |
| 多言語 | ○ | 日本語中心 | 日本語のみ | ○ |
| フォールバック | 文字bigram | - | - | - |

**決定（ADR-0016, Proposed）**: `Intl.Segmenter("ja", {granularity:"word"})` を第一候補、trigramと文字N-gramを併用。kuromojiはRecallBenchで有意な優位が実測された場合のみ再検討（P1以降）。

## 6. ベクトル検索（3案以上）

| 基準 | 正確なコサインスキャン（P1既定） | `sqlite-vec` 0.1.9 | HNSW（usearch/hnswlib等） | 専用ベクトルDB（Qdrant等） |
| --- | --- | --- | --- | --- |
| ライセンス | 自前（MITコード） | MIT OR Apache | 各ライブラリ依存 | 各製品 |
| 依存 | 0 | 拡張（ロード） | ネイティブ | 外部サービス |
| 100k件の速度 | 中（チャンク走査） | 高速 | 高速 | 高速 |
| 100万件 | 遅い | 中 | 高速 | 高速 |
| 精度 | 完全 | 完全（flat） | 近似（再現率設定） | 近似 |
| 運用 | 最小 | 低 | 中 | 高 |
| 成熟度 | - | 0.x（pre-1.0） | 高 | 高 |

試算: 100k文書 × 384次元 × 4バイト = 約153MB（メモリ常駐時）。全件スキャンは一度に全件を保持せずチャンク処理する。

**確認済み（2026-12-17）**: `sqlite-vec` は README 自身が pre-v1 と明記。安定版は v0.1.9（2026-03-31）で、ANN索引はalpha系。複数の独立追跡で保守停滞が指摘されている。したがって中核依存にはしない。

**決定（ADR-0018, Proposed）**: P1は正確なコサインスキャンを既定（≤100k）。性能評価で閾値を超えた場合に `sqlite-vec` をオプトイン（flat、バージョン固定）。HNSWと専用DBはP2以降、100万件規模の実測が必要になった場合のみ。Embedding未導入でも検索は成立する。

## 7. Embeddingモデル（3案以上）

| 基準 | multilingual-e5-small（P1既定） | multilingual-e5-base | bge-m3 | paraphrase-multilingual-MiniLM |
| --- | --- | --- | --- | --- |
| 次元 | 384 | 768 | 1024 | 384 |
| 多言語品質 | 中〜高 | 高 | 最高クラス | 中 |
| サイズ/速度 | 小/速い | 中/中 | 大/遅い | 小/速い |
| 日本語 | 対応 | 対応 | 強い | 対応 |
| ライセンス | MIT（モデルカードで確認） | MIT | MIT | Apache-2.0 |
| ローカル実行 | Transformers.js | 可（重い） | 可（非常に重い） | 可 |

**確認済み（2026-12-17, Hugging Faceモデルカード）**: `multilingual-e5-small` は118Mパラメータ、12層、384次元、最大512トークン、MITライセンス、約100言語（日本語を含む）に対応。

**決定（ADR-0019, Proposed）**: P1の既定は `multilingual-e5-small`（Transformers.js, ONNX, 384次元、`query:`/`passage:` プレフィックス）。RecallBenchで `e5-base` と比較し、精度改善が p95 劣化に見合う場合のみ変更。`bge-m3` はP1では不採用（サイズ）。

**注意**: モデルのパラメータ数・ファイルサイズ・ライセンスはモデルカードで実装時に確認する（本表は相対評価）。

## 8. Embedding実行基盤

| 基準 | Transformers.js 4.3.2 | onnxruntime-node 直接 | llama.cpp / GGUF | 外部API |
| --- | --- | --- | --- | --- |
| 依存 | ONNX（Node/Bun） | ONNX | ネイティブ | ネットワーク |
| モデル入手 | Hugging Face | 手動 | GGUF | ベンダー |
| オフライン | ○（事前取得） | ○ | ○ | × |
| 導入容易性 | 高 | 中 | 低 | 高 |
| プライバシー | ローカル | ローカル | ローカル | 送信 |

**決定**: Transformers.js（Apache-2.0）を採用候補。モデルは初回取得後ローカルキャッシュし、オフラインで使える。外部Embedding APIは選択肢としてのみ（既定無効）。

## 9. その他の選定

| 領域 | 候補 | 決定 | 理由 |
| --- | --- | --- | --- |
| 言語 | TypeScript | 採用（確定） | クライアント/OSSエコシステム、型安全性 |
| パッケージ管理 | Bun / pnpm / npm | Bun（開発）+ npm互換公開 | 高速、ロックファイル1つ |
| テスト | Vitest 5.1.2 / node:test / bun:test | Vitest | モック・並列・レポーター、両ランタイムで動作 |
| スキーマ | Zod 4.6.7 / Valibot / TypeBox | Zod | 判別共用体、MCPとの相性、エコシステム |
| CLI | commander 15 / citty / yargs | commander | 成熟、型、軽量 |
| Git操作 | git CLI / isomorphic-git / simple-git | git CLI（薄いラッパー） | 既存認証・Worktree・挙動の一貫性 |
| HTTP（P2） | Hono 5.0.3 / Fastify / node:http | Hono（必要時のみ） | 軽量、Web標準 |
| 機密検査 | secretlint 14.1.0 / gitleaks / trufflehog | secretlint（第一候補）、gitleaksは任意 | npm完結。gitleaksのnpmパッケージは公式Goバイナリと同一とは限らないため |
| 依存境界検査 | dependency-cruiser 18.9.1 / madge / 自作 | dependency-cruiser | ルール表現、成熟 |
| MCP | @modelcontextprotocol/sdk 1.32.2 | 採用 | 公式SDK。ライセンスはnpmメタデータMIT / GitHubメタデータNOASSERTION。LICENSEは実装時に確認 |
| 形式/整形 | Biome 2.6.11 | 採用（確定） | 高速、Lint+Format一体 |
| フック | Lefthook 2.3.3 | 採用（確定） | 並列、言語非依存 |

- ライセンスは `npm view` のメタデータで確認（2026-12-17）。正式採用時に LICENSE ファイルを確認する。
- `sqlite-vec` は MIT OR Apache、`@huggingface/transformers` は Apache-2.0、`@biomejs/biome` は MIT OR Apache-2.0。

## 10. 決定サマリー

| ID | 決定 | Status |
| --- | --- | --- |
| TECH-01 | TypeScript（strict） | Accepted |
| TECH-02 | サポートランタイム Node 24 LTS、Bunは開発/任意 | Proposed |
| TECH-03 | SQLiteドライバーはポート化、P0既定 `node:sqlite` | Proposed |
| TECH-04 | 検索はFTS5 + 完全一致 + trigram + Feature Hashing + 辞書 | Proposed |
| TECH-05 | 日本語分割は Intl.Segmenter + trigram + N-gram | Proposed |
| TECH-06 | ベクトル検索は正確スキャン → 必要時 sqlite-vec | Proposed |
| TECH-07 | Embeddingは multilingual-e5-small（P1） | Proposed |
| TECH-08 | Embedding実行は Transformers.js（P1） | Proposed |
| TECH-09 | テスト Vitest、スキーマ Zod、CLI commander | Proposed |
| TECH-10 | 機密検査 secretlint（gitleaks任意） | Proposed |

## 11. 未確認事項

- `node:sqlite` の長期的なAPI安定性、Bunでの互換性。
- `multilingual-e5-small` の日本語検索品質（実測必須）。
- `sqlite-vec` の安定性と `node:sqlite` でのロード可否。
- 各npmパッケージのLICENSEファイル（メタデータのみ確認）。
- Honoの採用要否（P2ダッシュボードの設計次第）。
