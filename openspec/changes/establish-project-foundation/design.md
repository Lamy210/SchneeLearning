## 背景（Context）

リポジトリには現在 `README.md` と `LICENSE` のみがある。製品コードはこれから書くため、最初のモジュールより先に品質ツールチェーンが必要になる。環境には Node 24.18.0、Bun 1.4.2、OpenSpec CLI 1.6.0 が導入済み（2026-12-17 確認）。方針により GitHub Actions が使えない場合があるため、ローカル検証を基準とする。

## 目標 / 非目標（Goals / Non-Goals）

- 目標: ワンコマンドのローカル検査、決定的なフック、非侵襲的な導入、初日からのアーキテクチャ境界、コミット束縛の証跡。
- 非目標: 製品ドメイン機能（学習/検索/Skill）、デプロイ、CIパイプライン（任意）、リリース自動化。検証CLI・Doctor・パッケージ骨格は対象に含む。

## 決定（Decisions）

- **配布はNode、開発はBun。** 理由: 最大の互換性と高速なインストール/テスト。代替: Nodeのみ（開発が遅い）、Bunのみ（互換性リスク）。ADR-0002参照。
- **`node:sqlite` を第一候補。** ローカル確認で SQLite 3.53.1 の FTS5 unicode61/trigram が動作し、Node 24.15以降 `node:sqlite` は Stability 1.2（Release Candidate）。代替: `better-sqlite3`（ネイティブABI）、`bun:sqlite`（ランタイム固定）。ドライバーポートで差し替え可能にする。ADR-0005参照。
- **Biome + Lefthook。** 高速で設定が一つ、言語非依存のフック。代替: ESLint+Prettier+Husky（遅く依存が多い）。
- **単なる終了コードではなく証跡。** SHAに束縛したJSON記録で、何が実行されたかをレビューできる。ただし証跡は「証明」ではない。

## リスク / トレードオフ（Risks / Trade-offs）

- [フックの `--no-verify` 回避] → PRの証跡要件とレビュー。
- [Biomeのルール不足（ESLint比）] → 型検査、Vitest、dependency-cruiserで補う。
- [Lefthookが既存フックを上書き] → 検出器と明示確認。
- [証跡はローカルで偽装可能] → 環境情報を含め、CI結果と照合。将来は署名付き証跡。
- [Windowsのシェル差異] → Windowsでテストし、フックコマンドをシェル非依存にする。

## 移行計画（Migration Plan）

グリーンフィールドのため移行なし。導入先では将来 `schnee init` が既存フックを検出した後にのみフックを導入し、ロールバックはLefthook管理セクションの削除（手順を文書化）。

## 未決事項（Open Questions）

- 機密検査ツールの最終決定（secretlint vs gitleaksバイナリ）は評価後。
- 証跡に署名（Sigstore等）を付けるかはP2で検討。
