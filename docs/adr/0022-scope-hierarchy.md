# ADR-0022: 知識は個人・組織・リポジトリ・コンポーネントの階層で管理する

| 項目 | 値 |
| --- | --- |
| Status | Proposed（確定方針: 階層管理） |
| Date | 2026-12-17 |
| Deciders | Lamy210 |
| Related | ADR-0004, ADR-0023, `docs/specifications/data-contracts.md` 第2節 |

## Context

知識の適用範囲は一様ではない。「今回のプロジェクトの制約」「チームの好み」「会社のセキュリティルール」「個人の癖」を同じ扱いにすると、過剰一般化（誤学習）か、適用漏れのどちらかになる。また、組織間のデータ分離はセキュリティ要件である。

## Decision

`ScopeRef` を判別共用体として導入する: `session`（一時、`sessionId` + `expiresAt` 必須、永続化・一般化不可）/ `personal`（`ownerId`）/ `organization`（`orgId`）/ `repository`（`orgId` + `repoId`）/ `component`（`orgId` + `repoId` + `component`）。必須フィールドの欠落はZodで拒否する。検索時の有効スコープは component → repository → organization → personal を積み上げ、認可されたもののみを含める。制約は広いスコープが強く、個人のプライバシー設定は最優先。一般化は最小スコープから始め、広いスコープへの昇格はR2承認。スコープの判定は検索条件段階で行う。

## Alternatives

| 代替 | 利点 | 不採用理由 |
| --- | --- | --- |
| フラット（全知識共通） | 単純 | 過剰適用・漏洩 |
| リポジトリのみ | シンプル | 組織ポリシー・個人設定を表現できない |
| タグのみ | 柔軟 | 権限の強制に使えない、階層解決が曖昧 |
| 階層スコープ（採用） | 権限・一般化・優先を表現 | 解決規則の複雑さ |

## Consequences

- 良い: 適用範囲が明示的。組織分離。一般化の制御。
- 悪い: スコープ解決のバグは重大（漏洩 or 適用漏れ）。
- 対策: クエリビルダーで省略不可、テスト、RecallBenchの権限ケース。

## Security Considerations

- 認可外スコープは検索時に除外（表示時だけ隠さない）。
- 組織データのインデックスは `org_id` を持ち、フィルタを強制。
- 個人データは既定で共有しない。

## Reconsideration Conditions

- 階層が実運用に合わない場合（例: チーム単位が必要）。
- マルチテナントの厳格な分離が必要になった場合（DB分離等）。

## References

- `docs/specifications/data-contracts.md`
- `docs/specifications/security-model.md`
