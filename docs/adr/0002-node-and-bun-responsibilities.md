# ADR-0002: Node.jsとBunの責務を分離する

| 項目 | 値 |
| --- | --- |
| Status | Proposed |
| Date | 2026-12-17 |
| Deciders | Lamy210 |
| Related | ADR-0001, ADR-0005, `docs/research/technology-selection.md` |

## Context

配布先の開発者は多様な環境を持つ。Node.js 24 LTSは最も互換性が高く、`node:sqlite`（Stability 1.2, Release Candidate）や `Intl.Segmenter` を標準で提供する（ローカル確認: Node 24.18.0, SQLite 3.53.1, FTS5 trigram動作）。Bun 1.4.2はインストール・テスト・バンドルが高速で、`bun:sqlite` を持つ。両方を無秩序にサポートすると、SQLite・テスト・ビルドの挙動差でバグが増える。

## Decision

- 製品のサポートランタイム: **Node.js 24 LTS**。
- 開発ツール: **Bun**（インストール、スクリプト実行、テストの高速化）。lockfileは1つ。
- Bunは任意の実行環境としてサポートするが、SQLiteはアダプターで差し替える。
- テストは両ランタイムで実行できる構成を目標とし、公式サポートはNodeを基準とする。

## Alternatives

| 代替 | 利点 | 不採用理由 |
| --- | --- | --- |
| Nodeのみ | シンプル、互換性最大 | 開発速度（インストール・テスト）の利点を失う |
| Bunのみ | 高速、All-in-one | 互換性・エコシステム・ネイティブ依存のリスク |
| Deno | 標準重視 | クライアント/ツールの対応が限定的 |

## Consequences

- 良い: 配布はNode、開発はBunで高速。ポートで差異を吸収。
- 悪い: 二つのランタイムの差をテストするコスト。
- 中: `packageManager` と `engines` を明示。

## Security Considerations

- ランタイムごとに依存の解決結果が変わらないようlockfileを固定する。
- Bun固有の挙動にセキュリティ判断を依存させない。

## Reconsideration Conditions

- Bunの互換性が十分に高まり、Node専用機能が必要なくなった場合。
- `node:sqlite` のAPI変更で深刻な移行コストが発生した場合。

## References

- https://nodejs.org/docs/latest-v24.x/api/sqlite.html （Stability 1.2, Release Candidate）
- `docs/research/technology-selection.md`
