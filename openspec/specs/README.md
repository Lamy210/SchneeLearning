# openspec/specs

このディレクトリは現在意図的に空です（`README.md` のみ）。

- SchneeLearningはまだ実装が存在しないため、「現在の動作」を表すベースラインspecを持ちません。
- すべての要件は `openspec/changes/` のChange内に記述されています。
- Changeが実装され `openspec archive <change>` された時点で、その差分がここへ統合され、capability specが生成されます。

> **アーカイブ順序**: Changeは `docs/roadmap.md` の依存順にアーカイブしてください。`Modified Capabilities` を持つChangeは、そのcapabilityを導入した依存先Changeがアーカイブ済みであることを前提とします。並行アーカイブは行わず、`openspec validate --all --strict` と `openspec doctor` で確認します。

OpenSpecの運用:

```sh
openspec list                  # Change一覧
openspec validate --all --strict
openspec archive <change>      # 実装完了後
```

関連: `docs/roadmap.md`, `docs/traceability.md`。
