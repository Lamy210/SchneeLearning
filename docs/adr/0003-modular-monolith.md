# ADR-0003: モジュラーモノリスを採用する

| 項目 | 値 |
| --- | --- |
| Status | Proposed |
| Date | 2026-12-17 |
| Deciders | Lamy210 |
| Related | ADR-0004, ADR-0009, `docs/architecture/overview.md` |

## Context

8つの論理モジュール（Learn, Recall, Memory, Skill, Session, Quality, Connect, Governance）は密接に関係する。初期段階でマイクロサービス化やnpmパッケージ分割を行うと、ローカル完結・単一SQLite・単一Gitリポジトリという設計と衝突し、分散トランザクション・バージョン管理・ビルドの複雑性が増す。一方で、将来の分離可能性は確保したい。

## Decision

単一npmパッケージ内の**モジュラーモノリス**とする。論理モジュールは `src/<module>/` の境界で分離し、公開ポート（インターフェース）経由でのみ連携する。依存方向をdependency-cruiserで強制する。マイクロサービス化・パッケージ分割は、実測された必要性（別プロセス化、別言語化、独立配布）がある場合のみ行う。

## Alternatives

| 代替 | 利点 | 不採用理由 |
| --- | --- | --- |
| モノリス（境界なし） | 最速で書ける | 依存が絡み、学習エンジンが制御プレーンを変更しうる。レビュー困難 |
| マルチパッケージ（workspaces） | 境界が明示的 | 初期のビルド・リリース・循環管理コスト |
| マイクロサービス | 独立デプロイ | ローカル完結・SQLite・単一ユーザー体験と矛盾 |
| 単一ファイル | 最小 | 保守不能 |

## Consequences

- 良い: トランザクション境界が単純。デバッグしやすい。1つのCLIで完結。
- 悪い: 境界が規律依存 → 静的検査で強制する。
- 中: 将来の分離はポートの安定性で担保する。

## Security Considerations

- モジュール間の信頼境界を明示する。特に `connect`（未信頼入力）から `memory`/`governance`（制御）への経路は検証必須。
- 学習から制御プレーンへの書込を禁止する（ADR-0030）。

## Reconsideration Conditions

- 特定モジュールが別プロセス・別言語・別配布を必要とした場合。
- ビルド時間やテスト時間が実測で問題になった場合。

## References

- `docs/architecture/overview.md`
- `docs/specifications/quality-gates.md`（依存境界検査）
