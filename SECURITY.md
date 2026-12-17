# Security Policy

SchneeLearning は、エージェントの学習データとSkillを扱うため、セキュリティ上の問題を重大に扱います。

## Supported versions

仕様策定フェーズのため、実装はまだ提供されていません。リリース後は最新のマイナー系列をサポート対象とし、`README` またはリリースノートに明記します。

## Reporting a vulnerability

- **公開のIssueに秘密情報・脆弱性の詳細を書かないでください。**
- GitHub の Security Advisories（リポジトリの Security タブ → Report a vulnerability）から非公開で報告してください。
- 連絡が取れない場合のみ、リポジトリ管理者への非公開の連絡手段を使ってください。
- 次の情報を含めてください: 影響を受けるバージョン/コミット、再現手順、影響、想定される攻撃者、可能なら修正案。

## What to expect

- 受領確認と初回の評価を、できる限り速やかに行います（応答時間の保証はありません）。
- 修正・緩和・開示のタイミングは、影響とユーザーの安全を考慮して相談します。
- 報告者の希望に応じてクレジットを記載または匿名にします。

## Scope

対象: 本リポジトリのコード、仕様、OpenSpec、ツール。

特に重要なもの:

- 承認・失効の偽装や巻き戻し
- 失効済みSkillの再利用、権限外の知識取得
- 秘密情報の保存・送信（SQLite、Git、ログ、LLM送信）
- 学習からの制御プレーン変更（品質ゲート、ポリシー、フック）
- 悪意ある外部Skillの実行
- プロンプトインジェクションによる権限昇格

仕様上の設計判断は、通常のIssue/ディスカッションで扱ってください。

## Safe harbor

善意のセキュリティ調査で、本リポジトリの範囲内（自身の環境・テストフィクスチャ）に限定した再現を行い、データや第三者システムを侵害しない場合は、歓迎します。外部システム・外部リポジトリへのテストは行わないでください。

## Related documents

- `docs/specifications/security-model.md`
- `docs/evaluation/security-evaluation.md`
- `docs/adr/0023-secret-handling.md`
- `docs/adr/0030-self-improvement-boundary.md`
