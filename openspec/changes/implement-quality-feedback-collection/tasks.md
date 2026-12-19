## 1. 診断収集

- [ ] 1.1 Biome JSON、tsc、Vitest JSON、build、CI、レビュー、hook、client の収集器を実装する。
- [ ] 1.2 読み取り専用を保証し、設定ファイルを変更しないテストを追加する。
- [ ] 1.3 診断源の欠落を許容する。

## 2. 正規化

- [x] 2.1 `DiagnosticEnvelope` スキーマを実装する。
- [x] 2.2 fingerprint とメッセージ正規化（パス・数値・一時ディレクトリ）を実装する。
- [x] 2.3 同一fingerprintの集約（回数、初回/最終、セッション）を実装する。
- [ ] 2.4 未知ソースを `unknown` として保存する。

## 3. 分類

- [ ] 3.1 9分類（format-only〜flaky）を実装する。
- [x] 3.2 format-only/mechanical-lint を知識化しない。
- [ ] 3.3 閾値（3セッションまたは5回）とセキュリティ即時化を実装する。

## 4. 学習連携と再検証

- [ ] 4.1 Lesson / Skill / Regression Test Candidate / Quality Rule Candidate への分類を学習エンジンへ渡す。
- [ ] 4.2 修正差分を作業コピーで適用し、再検証結果を記録する。
- [ ] 4.3 自動修正を無条件にコミットしない。

## 5. 承認境界

- [x] 5.1 学習から品質設定への書込を拒否する。
- [ ] 5.2 設定変更PR用のテンプレート（候補ID、根拠、影響、ロールバック）を用意する。

## 6. 検証

- [ ] 6.1 各診断源のフィクスチャテスト。
- [x] 6.2 `openspec validate implement-quality-feedback-collection --strict`。
