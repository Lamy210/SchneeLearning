## ADDED Requirements

### Requirement: 原文と識別子を保持する
`RET-001` すべての検索対象レコードは原文を保持しなければならない（SHALL）。コード、識別子、パス、診断IDは自然言語向け正規化で変更してはならず（SHALL NOT）、正規化・分割・翻訳・別名は別フィールドとして保存しなければならない（SHALL）。

#### Scenario: 識別子の往復
- **WHEN** `getUserId` や `TS2345` を索引化して取得する
- **THEN** 完全な原文が変更されずに返る

#### Scenario: 全角入力
- **WHEN** クエリが全角文字を含む
- **THEN** 照合にはNFKC形を使い、保存された原文は変更しない

#### Scenario: コードフェンス
- **WHEN** 知識レコードがコードフェンスを含む
- **THEN** その内容は完全一致のために小文字化・単語分割されない

### Requirement: 日本語と英語を適切に分割する
`RET-002` 日本語は利用可能な場合 `Intl.Segmenter`（word、word-likeセグメント）で分割し、利用不可なら文字bigramへフォールバックしなければならない（SHALL）。英語は単語境界で分割し、CamelCase/snake_caseは原文形と分割形の両方で索引化しなければならない（SHALL）。

#### Scenario: 日本語文
- **WHEN** 日本語文を索引化する
- **THEN** word-likeセグメントが保存され、原文も保持される

#### Scenario: Segmenterが利用不可
- **WHEN** `Intl.Segmenter` が存在しない
- **THEN** 文字bigramを使い、フォールバックを記録する

#### Scenario: CamelCase
- **WHEN** `parseHTTPResponse` を索引化する
- **THEN** 原文と `parse`, `HTTP`, `Response` の形で検索できる

### Requirement: 語彙アームはFTS5に基づく
`RET-003` 検索エンジンは、分割テキスト上のBM25アーム、部分一致/CJK用のtrigramアーム、3文字未満用の部分一致経路、識別子・パス・ルールID・エラーコード・ハッシュ用の完全一致アームを提供しなければならない（SHALL）。

#### Scenario: エラーコード
- **WHEN** クエリが `SQLITE_BUSY` である
- **THEN** 完全一致が先頭に来て、語彙一致が続く

#### Scenario: 2文字の日本語トークン
- **WHEN** クエリが2文字のトークンである
- **THEN** trigramは使われず、部分一致/特徴量経路が使われる

#### Scenario: アームの障害
- **WHEN** trigram索引が利用できない
- **THEN** 他のアームが結果を返し、`degraded: ["trigram"]` が報告される

### Requirement: Feature Hashingはモデル不要の類似度アームを提供する
`RET-004` エンジンは、符号付き文字2-3gramと語のTF-IDF特徴量を固定次元へハッシュし、L2正規化して計算しなければならず（SHALL）、Embeddingモデルなしでコサイン類似度を提供できなければならない（SHALL）。

#### Scenario: 誤字の許容
- **WHEN** クエリに軽微な誤字がある
- **THEN** 特徴量アームが対象文書を返しうる

#### Scenario: モデルなし動作
- **WHEN** Embeddingモデルが未導入である
- **THEN** 特徴量アームは通常どおり動作する

### Requirement: 辞書拡張は明示的である
`RET-005` Git管理の用語辞書は、標準語を日英の別名・略語へ対応付け（SHALL）、`doNotTranslate` を尊重し（SHALL）、元のクエリ語を削除してはならない（SHALL NOT）。

#### Scenario: 日→英の用語
- **WHEN** クエリに英語別名を持つ日本語の用語が含まれる
- **THEN** 辞書アームは両方の形を検索し、原文は保持される

#### Scenario: 保護用語
- **WHEN** 用語が `doNotTranslate`（例: `SQLite`）である
- **THEN** 翻訳も分割もされない

### Requirement: クエリプランナーが分類・計画する
`RET-006` プランナーはクエリを分類し（自然言語、識別子、エラーコード、パス、ルールID、引用句、混在言語）、言語をヒューリスティックに判定し（SHALL）、理由を記録してアームと件数上限を選択しなければならない（SHALL）。

#### Scenario: 混在クエリ
- **WHEN** クエリが日本語の語と英語の識別子を混ぜる
- **THEN** 計画は語彙アームと完全一致アームを有効にし、`language: mixed` を記録する

#### Scenario: 空クエリ
- **WHEN** 正規化後にクエリが空になる
- **THEN** 検索を実行せず、検証エラーを返す

### Requirement: ランキングはRRFで融合し、生スコアを加算しない
`RET-007` アームの結果は重み付きReciprocal Rank Fusion（`w_arm / (k + rank)`、既定k=60）で融合しなければならず（SHALL）、完全一致は優先ティアとして融合順の前に配置し（SHALL）、同一ティア内ではRRFスコア、同点時は完全一致順位で順位を解決し（SHALL）、RRFのアーム重みを持ってはならない（SHALL NOT）。アームの重みは設定可能かつ評価駆動でなければならない（SHALL）。

#### Scenario: スコアを加算しない
- **WHEN** BM25スコアとコサイン類似度が同時に利用できる
- **THEN** 融合前に順位へ変換される

#### Scenario: 単一アーム
- **WHEN** 1つのアームのみが結果を返す
- **THEN** 融合はそのアームの順序を保つ

#### Scenario: 重みの変更
- **WHEN** 重みを変更する
- **THEN** 設定と評価結果が記録される

### Requirement: 再ランキングとMMRは融合後に動作する
`RET-008` 決定的な再ランキング（タイトル/完全一致/スコープ距離/鮮度/Skill成功率/未検証ペナルティ）は並べ替えのみを行わなければならず（SHALL）、MMRは有効時に冗長性を下げなければならない（SHALL）。

#### Scenario: スコアを書き換えない
- **WHEN** 再ランキングが順序を変える
- **THEN** 融合スコアは再計算されず、新しい関連度として表示されない

#### Scenario: 多様性
- **WHEN** 上位結果が近似重複である
- **THEN** MMRが多様で関連する結果を押し上げる

### Requirement: 認可と有効性はランキング前に強制される
`RET-009` スコープ認可、組織分離、状態（`active`）、置換、失効、期限切れは採点前のクエリ条件として適用しなければならず（SHALL）、文脈注入前に再確認しなければならない（SHALL）。

#### Scenario: 権限外の組織
- **WHEN** ユーザーが権限のない組織の知識を検索する
- **THEN** その組織の文書は0件も返らない

#### Scenario: 失効したSkill
- **WHEN** 索引化後にSkillが失効する
- **THEN** 返されず、注入されない

#### Scenario: 古いキャッシュ
- **WHEN** 索引に置換済みレコードが残っている
- **THEN** 有効性フィルタが除外する

### Requirement: 結果は予算内・根拠付きで、無関連なら拒否される
`RET-010` 結果は一致根拠を含まなければならず（SHALL）、トークン予算内に切り詰めと明示を伴って収まらなければならず（SHALL）、関連閾値を満たすものがない場合は `noAnswer` を返さなければならない（SHALL）。

#### Scenario: トークン予算
- **WHEN** 結果が設定予算を超える
- **THEN** 下位結果が切り詰められ、`truncated: true` が返る

#### Scenario: 関連知識なし
- **WHEN** 閾値を超えるものがない
- **THEN** `noAnswer: true` が返り、文脈は注入されない

#### Scenario: 根拠
- **WHEN** ヒットを返す
- **THEN** 一致したアームとフィールドを列挙する

### Requirement: 検索利用を記録する
`RET-011` エンジンは、注入・参照・Skillロードされた結果と、可能な場合はその成果を記録しなければならない（SHALL）。これは効果測定のためで、秘密を保存してはならない（SHALL NOT）。

#### Scenario: 注入の記録
- **WHEN** 結果をクライアントの文脈へ注入する
- **THEN** 知識ID、セッション、予算を結ぶ利用記録が残る

### Requirement: 検索は決定的で再構築可能である
`RET-012` 同一データ・設定・シードに対して、結果と順序は同一でなければならず（SHALL）、索引はGitとローカルイベントから再構築可能でなければならない（SHALL）。

#### Scenario: 同一クエリの反復
- **WHEN** 同じクエリを二度実行する
- **THEN** 順序付きID列が同一になる

#### Scenario: 再構築
- **WHEN** 索引を削除して再構築する
- **THEN** 同じクエリが同じ結果を返す

### Requirement: MCP検索サーバーを本Changeが実装する
`RET-013` 本Changeは stdio MCP サーバーを提供しなければならず（SHALL）、検索と知識参照のツールを公開し（SHALL）、Principal認可、有効性フィルタ、タイムアウト、縮退を強制しなければならない（SHALL）。承認・失効などの書込ツールは無認可で公開してはならない（SHALL NOT）。

#### Scenario: 検索ツール
- **WHEN** MCPクライアントが検索ツールを呼ぶ
- **THEN** Principalとスコープが検証され、失効・権限外が除外された結果が返る

#### Scenario: サーバー未起動
- **WHEN** MCPサーバーが起動していない
- **THEN** CLIとローカル検索は通常どおり動作する

#### Scenario: 承認ツール
- **WHEN** クライアントが承認系ツールを探す
- **THEN** 無認可の承認ツールは存在しない
