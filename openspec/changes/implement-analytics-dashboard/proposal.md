## Why

学習・検索・品質の傾向を人間が把握できると、改善と監査が進む。ただしセッション内容や機密を表示するダッシュボードはリスクが大きい。集計値のみを扱うローカル限定の分析を提供する。

## What Changes

- SQLiteから指標を集計する（学習候補、承認、検索、品質、コスト）。
- ローカル限定（127.0.0.1）のHonoベースのWebダッシュボードを実装する（P2）。
- 認証トークンとCSRF対策を実装する。
- 生コンテンツを表示せず、集計とメタデータのみを表示する。
- 学習分析と品質学習分析のレポートを出力する。
- 読み取り専用を保証する。

## Capabilities

### New Capabilities

- `analytics`: 指標集計、分析レポート、ローカルダッシュボード、プライバシー制御。

### Modified Capabilities

## Impact

- `src/analytics/` と `src/cli`（`schnee analytics`、`schnee dashboard`）。
- Honoは本Changeでのみ導入する（P2）。
- 機密・スコープフィルタを必須にする。
