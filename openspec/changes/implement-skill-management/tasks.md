## 1. レジストリと標準形式

- [x] 1.1 `SkillRecord` スキーマと `schnee.skill.json` の直列化を実装する。（`src/skill/sidecar.ts` の `skillVersionRecordSchema` / `parseSkillSidecar` / `serializeSkillSidecar`、tests/unit/skill-sidecar.test.ts）
- [x] 1.2 標準のみのfrontmatterと名前検証を伴う `SKILL.md` の解析/生成を実装する。（`src/skill/skill-md.ts` の `parseSkillMd` / `renderSkillMd`、tests/unit/skill-md.test.ts）
- [x] 1.3 `SKILL.md` + 参照ファイルの `contentHash` を計算し、ガバナンス射影（contentHash + scope + capabilities + risk + appliesWhen）の承認ハッシュを保存する。（`src/skill/record.ts` の `computeContentHash` / `computeArtifactDigest` / `computeManifestDigest`、`SkillVersionRecord.contentHash` / `manifestDigest`）
- [x] 1.4 有効/無効な名前とサイドカー分離のゴールデンテストを追加する。（tests/unit/skill-md.test.ts: 標準名の表駆動テスト、制御フィールドが SKILL.md に現れずサイドカーに保持される検証）

## 2. ライフサイクル

- [x] 2.1 遷移表をデータとして表現する（from、to、実行者、ガード、副作用）。（`src/skill/lifecycle.ts` の `TRANSITION_RULES` / `TransitionRule`、`transition` は表のガードと副作用のみを実行）
- [x] 2.2 `statusVersion` のCASと追記専用履歴で遷移を実装する。
- [x] 2.3 禁止遷移と古い書き手を拒否する。
- [x] 2.4 承認を版+ハッシュへ束縛する。
- [x] 2.5 生成者/承認者の分離を強制する。
- [x] 2.6 遷移表から導出したモデルベーステスト（禁止遷移、CAS競合、承認/ハッシュ束縛、失効優先）を追加する。（tests/unit/skill-transition-model.test.ts: 全 12 状態 × 全ペアの許可/拒否、参照モデルとの一致、CAS、承認の全束縛フィールド、R2 の人間要件、失効優先、実行者制限）

## 3. 外部Skill

- [x] 3.1 取込（URL、コミット、ライセンス、ハッシュ）→ 検疫。（`installExternalSkill`: https 限定・同一オリジン・パス検査・ライセンス許可リスト・ハッシュ照合・常に Quarantined、tests/unit/external-skill-registry.test.ts）
- [x] 3.2 静的解析: スクリプト、ネットワーク、動的コマンド、トラバーサル、難読化、`allowed-tools`。（`src/skill/static-analysis.ts` の `analyzeSkillContent`、取込・キャッシュ読込時に添付、tests/unit/skill-static-analysis.test.ts）
- [x] 3.3 上流をピン留めし、明示更新時に再レビューを要求する。（`updatePinnedSkill`: `explicit` が無ければ現状維持、更新時は `reviewRequired: true` で再検疫、`external-cache` は version 単位で保存）
- [x] 3.4 人間承認と最小権限付与。（人間承認は `src/skill/lifecycle.ts` の承認ガード: Active 化は人間必須、R2 は human proof と独立レビュアー。権限は `src/skill/grants.ts` の `CapabilityGrant` / `effectiveCapabilities` / `canExecute` で既定なし・明示付与のみ・manifest 束縛・期限付き・語彙限定、tests/unit/skill-grants.test.ts）

## 4. エクスポートとロード

- [x] 4.1 Activeかつ認可済みのSkillのみを、設定されたディレクトリへマニフェスト付きでエクスポートする。（`selectExportableSkills` / `exportActiveSkills` / `verifySkillExport`、tests/unit/skill-registry.test.ts）
- [x] 4.2 `--dry-run` と出力先の許可リスト。（`exportActiveSkills` の `dryRun` / 必須 `allowedDirs`（Codex アダプター境界）、`isAllowedExportDir` は OS と同じ順序で symlink を解決して包含判定、マニフェスト id はパス区切り禁止。Skill エクスポートの CLI コマンドは未実装のためライブラリ層）
- [x] 4.3 クライアントの再確認限界を文書化する。（docs/specifications/skill-lifecycle.md §8.2）
- [x] 4.4 管理型MCPロードを既定とし、ネイティブSkillsエクスポートを互換モードに分離する。（`SkillDelivery` / `delivery` オプション: 既定 `managed`、`native-compat` では実行可能能力または R2 の Skill をエクスポートせず理由を報告）
- [x] 4.5 実行可能Skillのロード直前・実行直前の再検証を実装する。（`src/skill/load.ts` の `revalidateExecutableSkill`: 最新レコード・状態・版/内容/承認エポックの一致・承認束縛・失効・権限・成果物ハッシュを各段階で再確認、tests/unit/skill-load.test.ts）

## 5. ガバナンスと検証

- [x] 5.1 依存循環/競合/同名重複の検査。（`src/skill/consistency.ts` の `checkSkillConsistency`、tests/unit/skill-consistency.test.ts）
- [x] 5.2 権限付与を承認と分離し、既定をなしにする。（`selectExportableSkills` / `revalidateExecutableSkill` は `isAuthorized` を明示必須とし、既定許可なし）
- [x] 5.3 ロード時の失効再確認テスト。（tests/unit/skill-load.test.ts: revoked 状態・承認期限切れ・エポック変化で再検証が拒否）
- [x] 承認の再利用キー・冪等性・状態管理を実装する。（`src/skill/approval.ts`: `approvalKey`（manifestDigest + approvalEpoch + risk + role）、`ApprovalRegistry`（冪等記録・再利用・approved/rejected/conflict/expired/revoked の明示状態・失効優先）、tests/unit/skill-approval.test.ts）
- [x] 5.5 `openspec validate implement-skill-management --strict`。
