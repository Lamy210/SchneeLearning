# tools/spec

仕様文書の品質を保つ開発ツール。製品コードではなく、依存なしの Node.js ESM スクリプト。

| ツール | 目的 |
| --- | --- |
| `check-specs.mjs` | 相対リンク、コードフェンス/Mermaid、ADR索引、OpenSpecアーティファクト、Requirement→Scenario、壊れた記法を検査 |
| `check-ids.mjs` | 要件IDの名前空間（`docs/requirements.json`）への準拠、同一IDの意味衝突、Change-local接頭辞の所有外利用を検査 |

## 実行

```sh
node tools/spec/check-specs.mjs
node tools/spec/check-ids.mjs
node tools/spec/check-specs.mjs && node tools/spec/check-ids.mjs && openspec validate --all --strict
```

両スクリプトは問題がなければ終了コード 0、発見時は 1 を返す。

## IDレジストリ

`docs/requirements.json` が名前空間の正本。

- `families`: ID接頭辞と規範的な所有文書。
- `reservedChangePrefixes`: Change-localのID帯。所有Changeのディレクトリ外で使うと検査に失敗する。

新しいID帯を導入する場合は、レジストリへ追加し、`docs/traceability.md` §0 に理由を記録する。
