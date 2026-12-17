# requirements.json スキーマ

`docs/requirements.json` は要件IDの名前空間レジストリで、`tools/spec/check-ids.mjs` が検証する。

## トップレベル

| フィールド | 型 | 必須 | 説明 |
| --- | --- | --- | --- |
| `$schema` | string | - | 本ドキュメントへの参照（任意） |
| `version` | number | ○ | スキーマ版。現在 `1` |
| `description` | string | - | 用途 |
| `families` | array | ○ | ID接頭辞ファミリーの定義 |
| `reservedChangePrefixes` | array | - | Change-local の予約ID帯 |

## families[]

| フィールド | 型 | 必須 | 説明 |
| --- | --- | --- | --- |
| `prefix` | string | ○ | IDの先頭（例 `LEARN-`, `CLNT-UC-`）。最長一致で適用 |
| `canonical` | string | ○ | 正本の文書パスまたはディレクトリ（存在必須） |
| `description` | string | - | 人間向け説明 |

## reservedChangePrefixes[]

| フィールド | 型 | 必須 | 説明 |
| --- | --- | --- | --- |
| `prefix` | string | ○ | 予約するID帯（例 `CLNT-CC-`） |
| `change` | string | ○ | 所有する `openspec/changes/<change>/` |

## 検査規則

1. 同一IDが異なる文脈で定義されない（曖昧IDの禁止）。
2. 定義されたIDは `families` のいずれかの `prefix` に一致する。
3. `reservedChangePrefixes` のIDは所有Changeのディレクトリ内でのみ定義される。
4. `families[].canonical` が実在し、その中に `prefix` が出現する。
