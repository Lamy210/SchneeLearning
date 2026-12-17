# Quality Feedback Learning 仕様（SchneeQuality）

| 項目 | 値 |
| --- | --- |
| Status | Proposed |
| Version | 0.1 |
| Date | 2026-12-17 |
| Related | ADR-0007, ADR-0013, ADR-0025, ADR-0030, `docs/specifications/quality-gates.md` |
| Requirements | QFL-001〜QFL-0xx |

## 1. 目的

Biome、Lefthook、TypeScript、Vitest、CI、レビューの結果を学習エンジンへ取り込み、再発防止に再利用できる形へ分類する。単純なフォーマット違反を無条件にSkill化しない。

## 2. 診断ソース

| ソース | 取得元 | 信頼度 | 典型的な情報 |
| --- | --- | --- | --- |
| `biome` | `biome check --reporter=json` | T0 | ruleId, severity, file, range, fix |
| `tsc` | `tsc --noEmit --pretty false` | T0 | code (TS2345), file, line, message |
| `vitest` | JSON reporter | T0 | test name, status, error, duration |
| `build` | ビルドログ | T0 | error, file |
| `ci` | CIログ（任意） | T1 | 集約結果 |
| `review` | PRコメント・レビュー | T2 | 指摘本文、対象行 |
| `hook` | Lefthook失敗 | T0 | 実行コマンド、終了コード |
| `client` | エージェントの自己修正・ツール失敗 | T1/T2 | 文脈 |

- QFL-001: 取得は読み取り専用で行い、ツールの設定を変更しない。
- QFL-002: 診断の再実行（再検証）が可能で、結果を元の診断に紐づける。

## 3. 正規化（DiagnosticEnvelope）

正式スキーマは `docs/specifications/data-contracts.md` 第7節。必須フィールド:

`source`, `ruleId`, `code`, `severity`, `message`, `file`, `range`, `fingerprint`, `relatedCommit`, `fix`, `verification`, `occurrence`, `recurrence`, `classification`。

- QFL-010: `fingerprint = sha256(source | ruleId | code | normalizedMessage | normalizedFile)`。行番号は含めるか別フィールドとし、行移動で重複扱いにならないようにする（位置は `occurrence` に持つ）。
- QFL-011: メッセージの正規化では、パス・数値・一時ディレクトリをプレースホルダ化する。
- QFL-012: 未知のソース・ルールは捨てずに `source=unknown` として保存する。
- QFL-013: 同一fingerprintの診断は1レコードに集約し、発生回数・初回/最終時刻・セッションを記録する。

## 4. 分類

診断を「学習する価値」で分類する。分類は決定的ルールを第一とし、LLMは任意の補助。

| 分類 | 例 | 学習成果 |
| --- | --- | --- |
| `format-only` | Biome formatter、空白、改行 | 学習しない。集約統計のみ |
| `mechanical-lint` | import順、未使用変数（自動修正可能） | 原則学習しない。設定で解決できるなら品質ルール候補の検討対象 |
| `semantic-lint` | noExplicitAny、noFloatingPromises | Lesson / Quality Rule Candidate |
| `type-error` | TS2345、TS2322 | Lesson（原因が再発性なら） |
| `test-failure` | 失敗テスト | Lesson / Regression Test Candidate |
| `build-failure` | 依存解決、設定ミス | Lesson / Procedure |
| `review-comment` | 「このAPIは使わないで」 | Lesson / Preference / Constraint 候補 |
| `security` | 秘密混入、危険API | Lesson（強制）+ 即時警告。設定変更は人間承認 |
| `flaky` | 同一条件で結果が揺れる | 保留（統計が十分になるまで） |

- QFL-020: `format-only` と `mechanical-lint` は知識レコードを生成しない。
- QFL-021: 候補化の閾値は同一fingerprint（または検証済みの共通原因）単位で適用し、既定は「5回以上」かつ「3セッション以上」（AND）。分類単位は統計のみに使う。
- QFL-022: 1回限りの失敗でも、セキュリティまたはデータ損失に関わる場合は即時候補化する。
- QFL-023: 分類の根拠（ルール、回数、再検証）を候補に保存する。

## 5. 学習エンジンへの統合

フロー: 収集 → 正規化 → fingerprint集約 → 再検証 → 分類 → 候補生成 → 既存知識比較 → リスク評価 → 承認 → 有効化。

| 候補種別 | 生成条件 | 承認 |
| --- | --- | --- |
| Lesson | 意味的診断の再発、修正の成功 | R1 |
| Skill | 手順化できる修正パターン（複数ファイル、複数回） | R2 |
| Regression Test Candidate | テスト失敗の再現条件が明確 | R1 |
| Quality Rule Candidate | Lintで未検出の再発パターン、設定で防げる | R1（候補）/ R2（設定変更） |

- QFL-030: 診断の再発は「同一fingerprint」または「同一原因の異なる表現」で判定し、後者は推論として記録する。
- QFL-031: 修正差分（fix）がある場合は、適用→再検証→結果を候補の根拠に含める。適用はサンドボックス/作業コピーで行う。
- QFL-032: 自動修正を無条件にGitへコミットしない。
- QFL-033: テスト失敗から回帰テスト候補を作る場合、最小再現を含める。

## 6. 承認境界（品質設定）

- QFL-040: 学習エンジンは制御プレーン設定を直接変更できない。保護対象の正本リストは `docs/specifications/security-model.md` の `SEC-INV-016` を参照する。
- QFL-041: Quality Rule Candidate は知識として保存され、設定変更は人間承認（R2）と別PRで行う。
- QFL-042: 設定変更PRには、候補ID、根拠、影響範囲、ロールバック方法を含める。
- QFL-043: 品質ルールの有効化後、既存コードへの影響を評価し、必要なら段階導入（warning→error）する。

## 7. 指標

| 指標 | 定義 | 用途 |
| --- | --- | --- |
| 再発率 | 同一fingerprintの再発 / 修正件数 | 学習効果 |
| 修正成功率 | 修正後に再検証合格した割合 | 品質 |
| 候補化精度 | 人間が採用した候補 / 生成候補 | 誤学習 |
| 誤検出率 | 不要な候補 / 全候補 | ノイズ |
| Time-to-fix | 診断発生から解決まで | 生産性 |
| ルール化率 | Quality Rule Candidate のうち設定化された割合 | 改善 |

- QFL-050: 指標はLearningBenchの一部として測定し、自己申告と実測を区別する。

## 8. プライバシー

- 診断メッセージに含まれるコード断片はD1/D2として扱い、外部LLM送信時は分類に従う。
- ファイルパスはリポジトリ相対に正規化し、ホームディレクトリ名を保存しない。
- CIログの取り込みは、認可されたソースのみ。

## 9. 受入条件

| ID | 条件 |
| --- | --- |
| QFL-AC-01 | Biome/tsc/VitestのJSON出力をDiagnosticEnvelopeへ正規化できる。 |
| QFL-AC-02 | format-onlyが知識化されない。 |
| QFL-AC-03 | 同一fingerprintが1レコードに集約され、回数が増える。 |
| QFL-AC-04 | 修正→再検証→候補根拠の流れが動作する。 |
| QFL-AC-05 | 学習エンジンから設定ファイルへの書込が拒否される。 |
| QFL-AC-06 | セキュリティ診断が即時候補化される。 |

## 10. 未決事項

- 再発閾値の最適値（LearningBenchで調整）。
- レビューコメントの意図分類の精度。
- CIログの正規化フォーマットの範囲。
