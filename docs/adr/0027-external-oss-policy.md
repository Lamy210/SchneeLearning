# ADR-0027: 外部OSSは依存・参考・評価対象を分離して扱う

| 項目 | 値 |
| --- | --- |
| Status | **Accepted**（確定方針15・16） |
| Date | 2026-12-17 |
| Deciders | Lamy210 |
| Related | `docs/research/oss-evaluation.md`, ADR-0011, ADR-0019 |

## Context

競合OSS（repo-lessons、AutoSkill、claude-mem、Mem0、Letta、Graphiti/Zep、Hermes、Superpowers等）には学ぶべき設計がある。しかし、コードをそのまま内包・フォーク・移植すると、ライセンス・保守・セキュリティ・差別化の問題が生じる。

## Decision

- 競合製品のコードを内包・フォーク・移植しない。
- 汎用ライブラリ・標準仕様・適切なOSS依存は利用できる（SQLite、FTS5、MCP SDK、Zod、Biome、Lefthook、Vitest、Transformers.js、e5モデル等）。
- 調査・比較は独立環境で行い、結果を文書化する。
- 依存追加時はLICENSEを実際に確認し、互換性・保守・セキュリティを評価する。
- 参考にした設計は、出典を記録し、SchneeLearningの要件に合わせて独自に設計する。

## Alternatives

| 代替 | 利点 | 不採用理由 |
| --- | --- | --- |
| 競合をフォークして拡張 | 速い | 方針15に反する。ライセンス・保守・差別化の問題 |
| すべて自前 | 完全な自由 | 車輪の再発明、非現実的 |
| 競合をラップ | 統合が楽 | 依存と制約、差別化が弱い |
| 参考+汎用依存（採用） | 学習と独自性の両立 | 設計コスト |

## Consequences

- 良い: 独自の設計とライセンスの明確性。長期の保守性。
- 悪い: 同等機能を作るコスト。
- 対策: 設計調査と汎用部品の活用で短縮。

## Security Considerations

- 依存のサプライチェーン（lockfile、監査、ピン留め）。
- ライセンス不明のコードを取り込まない。
- 外部Skillは検疫・レビュー（ADR-0011）。

## Reconsideration Conditions

- 真正に汎用的でライセンス互換な部品として切り出せる場合（例: 独立した標準ライブラリ化）。
- 方針の変更が必要な場合は人間の判断とADR改訂。

## References

- `docs/research/oss-evaluation.md`
- `docs/research/competitive-analysis.md`
