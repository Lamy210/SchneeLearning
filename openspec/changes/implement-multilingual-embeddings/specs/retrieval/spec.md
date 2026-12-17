## ADDED Requirements

### Requirement: Embeddingアームは任意で遅延ロードされる
`DENSE-001` Embeddingアームは設定されている場合のみロードし（SHALL）、モデル未導入、ロード失敗、メモリ不足の場合は無効化して他のアームで検索を継続しなければならない（SHALL）。

#### Scenario: モデルなし
- **WHEN** モデルがインストールされていない
- **THEN** denseアームは無効化され、語彙検索が結果を返す

#### Scenario: ロード失敗
- **WHEN** ONNXのロードが失敗する
- **THEN** `degraded: ["dense"]` が報告され、検索は失敗しない

### Requirement: モデル入力はE5の規約に従う
`DENSE-002` クエリは `query: `、文書は `passage: ` のプレフィックスを付け（SHALL）、出力をL2正規化し（SHALL）、コサイン類似度で比較しなければならない（SHALL）。512トークン超過は分割する（SHALL）。文書が複数チャンクを持つ場合、文書スコアはチャンクの最大コサインを既定とし（SHALL）、平均等の代替は評価で比較した場合のみ採用する（SHALL）。

#### Scenario: 長文
- **WHEN** 文書が512トークンを超える
- **THEN** チャンクに分割され、各ベクトルが同じ文書IDに紐づく

#### Scenario: 正規化
- **WHEN** ベクトルを保存する
- **THEN** L2正規化済みで、コサインが内積で計算できる

### Requirement: ベクトルは内容ハッシュに束縛される
`DENSE-003` ベクトルは文書の `contentHash` とモデルIDに紐づけて保存しなければならず（SHALL）、内容またはモデルが変わった場合は再計算しなければならない（SHALL）。

#### Scenario: 内容変更
- **WHEN** 知識の本文が更新される
- **THEN** 古いベクトルは無効化され、次回計算される

#### Scenario: モデル変更
- **WHEN** Embeddingモデルを変更する
- **THEN** 旧ベクトルは使われず、再索引が要求される

### Requirement: 正確なスキャンはメモリを制限する
`DENSE-004` ベクトル検索は既定で正確なコサインスキャンを行い（SHALL）、全件を一度にメモリへ載せずチャンク処理し（SHALL）、設定されたメモリ上限を守らなければならない（SHALL）。

#### Scenario: 100k件
- **WHEN** 100,000件のベクトルを検索する
- **THEN** チャンク単位で処理され、RSSが上限を超えない

#### Scenario: 結果
- **WHEN** denseアームが結果を返す
- **THEN** 他アームと同じ権限・有効性フィルタを通過している

### Requirement: 権限と有効性はdenseでも強制される
`DENSE-005` denseアームの結果も、スコープ認可、状態、失効、期限切れのフィルタを通過しなければならない（SHALL）。

#### Scenario: 失効文書
- **WHEN** 失効した文書がベクトル索引に残る
- **THEN** 結果に含まれない

### Requirement: 融合はRRFを維持する
`DENSE-006` denseアームはRRFの一アームとして統合し（SHALL）、他のアームのスコアと直接加算してはならない（SHALL NOT）。

#### Scenario: スコアの混在
- **WHEN** denseのコサインとBM25が同時にある
- **THEN** 順位に変換してから融合される

### Requirement: オフラインとプライバシー
`DENSE-007` モデルは初回取得後にローカルキャッシュし（SHALL）、推論はローカルで行わなければならない（SHALL）。外部Embedding APIは明示設定時のみで、機密分類に従う（SHALL）。

#### Scenario: オフライン
- **WHEN** ネットワークがない
- **THEN** キャッシュ済みモデルで検索できる

#### Scenario: 外部API
- **WHEN** 外部Embedding APIが未設定である
- **THEN** 一切送信されない

### Requirement: 評価で導入を判断する
`DENSE-008` Embeddingあり/なしの比較をRecallBenchで行い（SHALL）、精度改善とレイテンシ・メモリのコストを記録しなければならない（SHALL）。

#### Scenario: 比較
- **WHEN** 同じデータセットで両構成を実行する
- **THEN** カテゴリ別の指標差とp95、RSSが報告される
