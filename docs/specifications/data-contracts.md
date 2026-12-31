# データ契約仕様

| 項目 | 値 |
| --- | --- |
| Status | Proposed |
| Version | 0.1 |
| Date | 2026-12-17 |
| Related | ADR-0004, ADR-0014, ADR-0022, ADR-0023 |
| Requirements | DATA-001〜DATA-0xx |

## 1. 共通規約

| ID | 規約 |
| --- | --- |
| DATA-001 | すべての永続レコードは `schemaVersion` を持ち、Zodスキーマで検証する。 |
| DATA-002 | IDは `<prefix>_<ULID>`（例: `kn_01J...`）。大文字小文字を区別する。 |
| DATA-003 | 日時はUTCのISO 8601（`2026-12-17T03:00:00.000Z`）。ローカル表示はUIで行う。 |
| DATA-004 | 内容ハッシュは正規化JSON（キーソート、UTF-8）のSHA-256（hex）。 |
| DATA-005 | 未知の列挙値は「未知」として保持し、破壊的に落とさない（前方互換）。 |
| DATA-006 | 機密区分 `D0`〜`D3` をレコード・フィールド単位で持てる。`D3` は永続化しない。 |
| DATA-007 | スキーマ変更は `schema_migrations`（SQLite）と Gitレコードの `schemaVersion` で管理する。 |
| DATA-008 | Gitレコードは1ファイル1レコード、決定的シリアライズ（`canonicalJson`: キー再帰ソート・空白なし・末尾改行）とする。同一入力は常に同一バイト列を生む（GOV-001）。 |
| DATA-009 | 列挙は将来拡張のため `unknown` フォールバックを持つ。 |
| DATA-019 | 列挙リテラルは小文字 snake_case（例 `active`, `pending_approval`）を正とし、文書中の表示名（Active, Pending Approval）は可読性のための表記である。コードと保存値はリテラルを使う。 |

### ID接頭辞

| 接頭辞 | 種別 |
| --- | --- |
| `kn_` | KnowledgeRecord |
| `sk_` | SkillRecord |
| `ev_` | LearningEvent |
| `ep_` | Episode |
| `cd_` | LearningCandidate |
| `ap_` | ApprovalRecord |
| `rv_` | RevocationRecord |
| `jz_` | Job |
| `ses_` | Session |
| `ss_` | SessionSnapshot |
| `dg_` | DiagnosticEnvelope |
| `pol_` | PolicyRecord |
| `sg_` | ScopeGrant |
| `hap_` | HumanApprovalProof |
| `vr_` | VerificationAttestation |

## 2. スコープ

```ts
type ScopeLevel = "personal" | "organization" | "repository" | "component" | "session";

type ScopeRef =
  | { level: "session"; sessionId: string; expiresAt: string }        // 一時。永続化・一般化不可
  | { level: "personal"; ownerId: string }
  | { level: "organization"; orgId: string }
  | { level: "repository"; orgId: string; repoId: string }
  | { level: "component"; orgId: string; repoId: string; component: string };

// 実行主体。すべての入口（検索・イベント登録・承認・失効・Skill取得・エクスポート・同期）で解決する。
interface Principal {
  schemaVersion: 1;
  id: string;
  type: "human" | "agent" | "service";
  displayName?: string;
  orgIds: string[];
  roles: string[];
  sessionId?: string;
  delegatedFrom?: string;      // 委任元 principal id
  authorizedScopes: ScopeGrant[];
  expiresAt?: string;
}

interface Role {
  id: string;
  name: "viewer" | "contributor" | "reviewer" | "approver" | "admin" | "security";
  permissions: string[];        // "knowledge.read", "candidate.create", "approval.r1", "approval.r2", "capability.grant", ...
}

interface ScopeGrant {
  schemaVersion: 1;
  id: string;                  // sg_（永続レコード。RevocationRecord の対象にできる）
  granteePrincipalId: string;  // 付与先 principal
  scope: ScopeRef;
  actions: ("read" | "write" | "approve" | "share")[];
  version: number;
  contentHash: string;
  approvalEpoch: number;
  grantedBy: string;           // principal id
  grantedAt: string;
  parentGrantId?: string;      // 委任元 grant
  inheritedActions?: string[]; // 親から継承した権限（⊆ 親の actions）
  expiresAt?: string;
  revokedAt?: string;          // 親失効時は連鎖失効
}
```

解決規則:

1. クエリ実行時の有効スコープは `component → repository → organization → personal` の順に積み上げる。
2. **認可**: ユーザーが所属する組織・アクセス権のあるリポジトリのみ。認可外は検索条件で除外。
3. **優先**: 制約（`constraint`）は広いスコープ（organization）が強い。個人のプライバシー設定は常に最優先。それ以外の知識は加算的に候補化し、矛盾は `Contradiction` として扱う（`docs/specifications/learning-engine.md` 6.2）。
4. `repoId` はリモートURLに依存しないよう、正規化したリモートURLのSHA-256先頭16文字＋表示名を設定に保存する。

### 2.1 Principalの確立とGrant

- 人間: OSのローカルセッション（uid）で「ローカル操作者」を識別する。ただし同一UIDでAIプロセスも動くため、これは人間承認の根拠にならない。
- エージェント/サービス: 人間または管理者が発行した署名付き委任トークンから解決する。自己申告のみの `type:"human"` や approver ロールを受理しない。
- 不変条件: 各 `grant.scope` は `principal.orgIds` の配下。委任時は `grant ⊆ 委任元grant`。
- 実効期限: `min(principal.expiresAt, grant.expiresAt, 親grantのexpiresAt...)`（チェーン全体の最小値）。session grant は `sessionId` と一致する。
- Principalが保持するGrant一覧は自己申告であり、そのまま認可根拠にしない。永続レコードと照合し、親Grantの失効は子Grantを連鎖失効させる。Grantの権限変更は再承認を要する。
- 解決できない・期限切れ・不一致は拒否（deny）する。

### 2.2 人間承認の信頼境界

- OSユーザーIDは同一UIDでAIプロセスも動くため、人間とエージェントを区別できない。OSセッションは「ローカル操作者」の識別にのみ使い、人間承認の根拠にしない。
- R2承認は独立した `ApprovalBroker` が発行する `HumanApprovalProof` を必須とする。ブローカーはエージェントのプロセスから秘密鍵・署名APIへアクセスできない形（OSの生体認証/システムダイアログ、別デバイス等）で人間の存在を確認する。
- 非対話のCLI操作は人間承認として扱わない。
- ブローカーが利用できない場合、R2は `PendingApproval` のままであり、`Active` になれない。
- 署名対象は `approvalId`、`manifestDigest`、`approvalEpoch`、`decision`、`risk`、`requiredApproverRole`、`policyVersion`、`nonce`（一度だけ）、`expiresAt`、`principalId` とする。
- ブローカーは確認前に、対象（ID・種別・スコープ）、実行権限、リスク、有効期限、失効参照の有無を人間が読める形で提示しなければならない。
- `nonce` は永続ストア（一意制約）で消費を記録し、並列・再送・再起動をまたいで一度だけ使用できる。同一nonceの二度目の証明は拒否する。

```ts
interface HumanApprovalProof {
  schemaVersion: 1;
  id: string;              // hap_
  approvalId: string;      // ap_
  principalId: string;
  manifestDigest: string;
  approvalEpoch: number;
  decision: "approved" | "rejected";
  risk: "R0" | "R1" | "R2";
  requiredApproverRole: string;
  policyVersion: string;
  nonce: string;
  issuedAt: string;
  expiresAt: string;
  brokerId: string;
  signature: string;       // ブローカー鍵。エージェント環境から読めない
}

interface ApprovalBroker {
  id: string;
  /** 人間の存在確認（OSの対話、生体認証等）を伴う。 */
  requestApproval(input: {
    approvalId: string;
    manifestDigest: string;
    nonce: string;
    expiresAt: string;
    principalId: string;
  }): Promise<HumanApprovalProof>;
}
```

## 3. テキスト

```ts
interface TextRecord {
  original: string;
  normalized: string;
  language: "ja" | "en" | "mixed" | "unknown";
  spans: { start: number; end: number; lang: "ja" | "en" | "other" }[];
  segments: string[];
  translations: TranslationRecord[];
  aliases: string[];
  termRefs: string[];
}

interface TranslationRecord {
  lang: "ja" | "en";
  text: string;
  provenance: "human" | "dictionary" | "llm";
  confidence: number;   // 0..1
  createdAt: string;
}
```

`original` は必須かつ不変。`normalized` は NFKC + 小文字化（自然言語のみ）。コード・識別子・パス・診断IDは `original` を保持し、正規化は別表現に限定する。

## 4. 知識レコード

```ts
type KnowledgeKind =
  | "fact" | "lesson" | "preference" | "decision" | "procedure"
  | "skill" | "negative_knowledge" | "constraint" | "hypothesis"
  | "regression_test_candidate" | "quality_rule_candidate";

type KnowledgeStatus =
  | "proposed" | "active" | "quarantined" | "superseded"
  | "deprecated" | "revoked" | "expired";

interface EvidenceRef {
  sourceGroup?: string;     // 同一情報源の証拠を1票にまとめる
  type: "event" | "commit" | "file" | "test" | "diagnostic" | "review" | "url" | "session" | "skill";
  id: string;
  locator?: string;     // パス、行、URL
  digest?: string;      // 内容ハッシュ
  note?: string;
}

interface KnowledgeRecord {
  schemaVersion: 1;
  id: string;                 // kn_
  kind: KnowledgeKind;
  scope: ScopeRef;
  generatedBy: { principalId: string; sessionId?: string; clientId?: string };
  title: string;
  statement: string;          // 規範的な内容
  rationale?: string;
  applicability?: {
    appliesWhen: string[];
    notAppliesWhen: string[];
    languages?: string[];
    paths?: string[];
  };
  confidence: number;         // 0..1（根拠の強さ。事実=1を強制しない）
  risk: "R0" | "R1" | "R2";
  status: KnowledgeStatus;
  approvalEpoch: number;       // 承認再利用キー用の状態世代
  version: number;            // 単調増加
  supersedes: string[];       // kn_
  supersededBy?: string;
  related: string[];          // kn_
  contradicts: string[];
  evidence: EvidenceRef[];
  durability: "ephemeral" | "persistent";
  sourceEvents: string[];     // ev_
  text: TextRecord;
  tags: string[];
  approvalRef?: string;       // ap_
  createdAt: string;
  updatedAt: string;
  reviewAfter?: string;
  expiresAt?: string;
  classification: "D0" | "D1" | "D2";
  contentHash: string;
  extensions?: Record<string, unknown>;
}
```

- `hypothesis` は `confidence < 0.5` かつ `status` が `active` でも「未検証」ラベルを検索時に付与する。
- `constraint` と実行可能 `skill` は R2 を既定とする。
- `supersededBy` があるレコードは検索で返さない（履歴参照は明示モードのみ）。
- `quarantined` は検索・ロードから除外され、復帰には新しい承認を要する。

## 5. イベント

```ts
type LearningEventType =
  | "prompt.submitted" | "user.correction" | "agent.response"
  | "tool.completed" | "tool.failed" | "file.changed"
  | "git.commit" | "pr.created" | "pr.updated" | "review.comment"
  | "lint.diagnostic" | "type.diagnostic" | "test.result" | "build.result"
  | "design.decision" | "session.started" | "session.ended"
  | "subagent.result" | "session.imported"
  | "skill.used" | "skill.feedback" | "quality.diagnostic";

interface RedactionReport {
  applied: boolean;
  detectors: string[];
  fields: string[];        // 例: payload.userMessage
  classification: "D0" | "D1" | "D2";
}

interface LearningEvent {
  schemaVersion: 1;
  id: string;              // ev_
  type: LearningEventType;
  source: {
    client: "claude-code" | "opencode" | "git" | "cli" | "quality" | "importer" | "system";
    clientVersion?: string;
    clientInstanceId?: string; // インストール単位で永続化するULID。再起動・再送で同一。欠落時は "unknown" として記録し警告する（冪等キーに使用）
    trust: "T0" | "T1" | "T2" | "T3";  // クライアント申告値。コアが型とアダプターIDから再導出し、申告値は無視する（不一致は記録）
  };
  sessionId?: string;      // ses_
  scope: ScopeRef;
  occurredAt: string;
  recordedAt: string;
  externalId?: string;
  contentHash: string;
  redaction: RedactionReport;
  payload: Record<string, unknown>;  // 型ごとの判別共用体（Zod）
}

// event_key の正準定義（全文書はこれを参照する）:
// event_key = sha256(source.client + "\0" + (source.clientInstanceId ?? "unknown") + "\0" + (sessionId ?? "") + "\0" + type + "\0" + (externalId ?? `${occurredAt}:${contentHash}`))
// externalId がある場合は再送に強く、ない場合は内容と時刻で近似する。
// イベント登録と派生ジョブ登録は同一SQLiteトランザクション（Outbox）で行う。
```

各 `type` のペイロードはZodの判別共用体で定義する。未知の `type` は保存し、学習では無視する。

## 6. Episode・候補

```ts
interface Episode {
  schemaVersion: 1;
  id: string;              // ep_
  episodeKey: string;
  sessionId?: string;
  scope: ScopeRef;
  eventIds: string[];
  startedAt: string;
  endedAt: string;
  taskSummary?: string;
  groupingVersion: string;
}

type CandidateDisposition =
  | "new" | "created" | "updated" | "merged" | "held" | "rejected" | "related";

interface LearningCandidate {
  schemaVersion: 1;
  id: string;              // cd_
  episodeId: string;
  proposedKind: KnowledgeKind | "skill";
  scope: ScopeRef;
  generatedBy: { principalId: string; sessionId?: string; clientId?: string };
  title: string;
  statement: string;
  evidence: EvidenceRef[];
  facts: string[];
  inferences: { text: string; basis: string[]; confidence: number }[];
  hypotheses: { text: string; testPlan?: string }[];
  generalizationBasis?: string;
  risk: "R0" | "R1" | "R2";
  riskReasons: string[];
  disposition: CandidateDisposition;
  dispositionReason?: string;
  relatedKnowledge: string[];
  mergedFrom?: string[];
  contradictions: string[];
  skillRequired: boolean;
  pipelineVersion: string;
  modelUsage?: ModelUsage;
  contentHash: string;
  createdAt: string;
  updatedAt: string;
}
```

## 7. 診断

```ts
interface DiagnosticEnvelope {
  schemaVersion: 1;
  id: string;              // dg_
  source: "biome" | "tsc" | "vitest" | "build" | "ci" | "review" | "hook" | "client";
  ruleId?: string;         // 例: lint/suspicious/noExplicitAny
  code?: string;           // 例: TS2345
  severity: "info" | "warning" | "error" | "fatal";
  message: string;
  file?: string;
  range?: { start: number; end: number; line?: number; column?: number };
  fingerprint: string;     // source + ruleId + code + normalized message + file
  relatedCommit?: string;
  fix?: { available: boolean; diff?: string; unsafe?: boolean };
  verification?: { rerunAt?: string; result: "passed" | "failed" | "skipped" };
  occurrence: { count: number; firstSeenAt: string; lastSeenAt: string; sessions: string[] };
  recurrence: "new" | "recurring" | "resolved" | "unknown";
  classification: "D0" | "D1" | "D2";
}
```

## 8. Skill

```ts
type SkillStatus =
  | "captured" | "candidate" | "validating" | "pending_review" | "pending_approval"
  | "active" | "quarantined" | "superseded" | "deprecated" | "revoked"
  | "rejected" | "archived";

interface SkillRecord {
  schemaVersion: 1;
  id: string;              // sk_（バージョンごとの不変レコード。状態機械はこのレコード単位）
  lineageId: string;       // 同一Skillの系譜（バージョン間で共通）
  name: string;            // Agent Skills の name と一致
  displayName?: string;
  version: number;
  status: SkillStatus;
  statusVersion: number;   // CAS
  approvalEpoch: number;    // 承認再利用キー用の状態世代。検疫・失効・承認対象の変更で増加し、通常のActive化では増加しない
  statusChangedAt: string;
  scope: ScopeRef;
  generatedBy: { principalId: string; sessionId?: string; clientId?: string };
  appliesWhen: string[];
  notAppliesWhen: string[];
  requires: string[];      // lineageId（Active版へ解決）
  conflictsWith: string[]; // sk_
  capabilities: ("read-files" | "write-files" | "run-scripts" | "network" | "spawn-agents")[];
  sandboxProfile?: string;
  risk: "R0" | "R1" | "R2";
  classification: "D0" | "D1" | "D2";
  provenance: {
    eventIds: string[];
    knowledgeIds: string[];
    commits: string[];
    changes: string[];
    external?: { url: string; commit?: string; license: string; author?: string };
  };
  validation: {
    schema: "passed" | "failed" | "pending";
    evidence: "passed" | "failed" | "pending";
    tests?: { passed: number; failed: number; lastRunAt?: string };
    lastRunAt?: string;
    lastResult?: string;
  };
  review?: { reviewerId: string; reviewerType: "human" | "agent"; decision: "approved" | "changes_requested"; at: string; rationale: string };
  approvalRef?: string;     // ap_ のみ（束縛ダイジェストは ApprovalRecord.subject.manifestDigest が持つ）
  contentHash: string;
  languages: string[];
  translations?: TranslationRecord[];
  history: SkillHistoryEntry[];  // append-only
  createdAt: string;
  updatedAt: string;
}

interface SkillHistoryEntry {
  at: string;
  from?: SkillStatus;
  to: SkillStatus;
  version: number;
  contentHash: string;
  actor: { type: "system" | "agent" | "human"; id: string };
  reason: string;
}
```

## 9. 承認・失効・監査

```ts
interface ApprovalRecord {
  schemaVersion: 1;
  id: string;              // ap_
  subject: { type: "knowledge" | "skill" | "policy" | "scope-grant"; id: string; version: number; contentHash: string; manifestDigest: string }; // Skill の id は版単位の sk_。lineage は manifest governance に含め、再利用は subjectId と manifestDigest が同一の場合のみ
  approvalEpoch: number;    // 対象レコードの approvalEpoch を写す（検疫・失効・承認対象の変更で増加。通常のActive化では増えない）。再利用キーに含める
  decision: "approved" | "rejected";
  risk: "R0" | "R1" | "R2";
  approver: { type: "human" | "agent" | "policy"; id: string; principalId: string; role: string; requestedRole: string };
  rationale: string;
  evidence: string[];
  createdAt: string;
  expiresAt: string;       // 承認の有効期限。期限切れは再利用しない
  chainPosition: number;   // スコープ別監査チェーン内の位置
  scopeKey: string;        // チェーンを分けるスコープ識別子（manifest 対象）
  modelUsage?: ModelUsage;
  prevHash: string | null; // 監査チェーン（record内に一度だけ含める）
  hash: string;            // sha256("schnee/approval/v1\0" + canonical(record without hash and signature))
  signature?: string;      // hash への署名（ユーザー設定鍵またはGit署名）
  humanProofRef?: string;  // hap_。R2では必須
}

// hashチェーンは偶発的な破損と単純な改変を検出するが、鍵なしでは意図的な再計算を防げない。
// 真正性（誰が承認したか）は署名付き記録・署名付きコミット・push済みアンカーで別途保証する。

interface RevocationRecord {
  schemaVersion: 1;
  id: string;              // rv_
  subject: { type: "knowledge" | "skill" | "policy" | "scope-grant"; id: string; version?: number; contentHash?: string };
  reasonCode: "incorrect" | "obsolete" | "security" | "user-request" | "policy" | "superseded";
  reason: string;
  revokedBy: { type: "human" | "agent" | "policy"; id: string; principalId: string };
  createdAt: string;
  chainPosition: number;   // スコープ別監査チェーン内の位置
  scopeKey: string;
  prevHash: string | null;
  hash: string;            // 承認と同じ正準化規則
  signature?: string;
}

// 失効の効力: version 指定がなければ、そのIDの chainPosition 以前に作成された全バージョンに及ぶ。
// それ以降の新バージョンは、失効を明示参照した新承認なしには有効化できない。
// 承認と失効は同一スコープの単一チェーンを共有し、追記は正本refへのCAS（必須）で行い、共通Gitディレクトリのロックは補助とする。
// チェーン分岐を検出した場合は自動修復せず、人間レビューへ回す。

// 承認対象の正準マニフェスト。承認は manifestDigest に束縛される。
interface ApprovalManifest {
  schemaVersion: 1;
  subjectType: "knowledge" | "skill" | "policy" | "scope-grant";
  subjectId: string;
  scopeKey: string;
  version: number;            // 識別子。manifestDigest の対象外（内容は artifactDigest が表す）
  // artifactDigest は subjectType ごとに定義する:
  // - knowledge: contentHash({ statement, normalizedText: text.normalized })
  //              ※ kind/scope/applicability/risk は governance 側に含め、artifactDigest から分離
  // - skill: 全ファイル(path, sha256, mode)のMerkle root + lineageId
  // - policy: canonical(rules)
  // - scope-grant: canonical(scope, actions, expiresAt, granteePrincipalId, parentGrantId)
  artifactDigest: string;
  governance: {
    scope: ScopeRef;
    classification: "D0" | "D1" | "D2";
    risk: "R0" | "R1" | "R2";
    capabilities?: string[];
    appliesWhen?: string[];
    notAppliesWhen?: string[];
    requires?: string[];
    conflictsWith?: string[];
    sandboxProfile?: string;
    grantActions?: string[];     // scope-grant のみ
    grantExpiresAt?: string;     // scope-grant のみ
    policyRulesDigest?: string;  // policy のみ
  };
  revocationRefs: { id: string; hash: string }[]; // 失効を明示参照する場合（rv_）
  manifestDigest: string;      // sha256(canonical(manifest without manifestDigest and version))
  // ※ version は識別子であり内容ではないため manifestDigest から除外（GOV-011）。
  //   KnowledgeRecord 自体には manifestDigest を持たず、ApprovalRecord.subject にのみ保持する。
}

// ハッシュの意味（正本）:
// contentHash   = 成果物ファイルの正準バイトのハッシュ。同一内容の識別（真正性ではない）。
// artifactDigest = subjectType 別の規範的射影。成果物の意味的内容の同一性。
// manifestDigest = artifactDigest + governance。承認対象全体の同一性。
// ApprovalRecord.hash = 承認レコード（署名除く）のチェーン完全性。真正性は署名と HumanApprovalProof。
// SkillRecord.classification は governance.classification の写しであり、不一致は承認無効。

// ブランチ切替・force push・古いバックアップによる承認/失効の巻き戻しを検出するためのローカル高点。
interface GovernanceWatermark {
  schemaVersion: 1;
  scopeKey: string;
  chainHeadHash: string;
  chainPosition: number;
  verifiedAt: string;
  subjectHeads: Record<string, { approvalId?: string; revocationId?: string; epoch?: number }>;
  source: "local" | "remote-anchor";
  trust: "anchored" | "local-verified" | "unverified"; // 下記
  anchor?: { ref: string; pushedAt?: string };  // push済みアンカー（refs/schnee/audit/<scopeKey> 等）
}

// 信頼レベル:
// - anchored: push済みアンカーに到達できる。
// - local-verified: ローカル水位が存在し、TTL（既定7日）以内。
// - unverified: どちらもない/古すぎる。
// 許可: 既存Activeの読取・イベント収集・検索は常に可。
// local-verified 以上が必要: 実行可能Skillのエクスポート、新規承認の有効化、組織同期。
// unverified かつ承認記録がある場合は隔離（fail closed）。
// 隔離された対象は検索・注入・エクスポート不可（メタデータの閲覧のみ可）。
// 正本ref: refs/schnee/governance/<scopeKey>。承認・失効はこのrefへのCAS追記で確定し、
// 作業ツリーのファイルはミラーである。ブランチ切替やWorktreeのチェックアウトは正本refを変更しない。

// 水位の検証:
// - 現在のチェーンにおいて chainPosition の記録ハッシュが chainHeadHash と一致すること、
//   または chainHeadHash が現在の先頭の祖先であること。
// - 同位置でハッシュが異なる場合は書換え/分岐と判定し、影響対象を隔離する。
// - 水位が存在せず承認記録がある場合は隔離を既定とする（fail closed）。
// - 水位はローカルDBだけでなく、push済みアンカー（Git ref / audit-head.json）にもミラーする。
//   古いバックアップと古いDBを揃えて復元しても、アンカーが後退を検出する。

interface ModelUsage {
  generatorModel?: string;
  reviewerModel?: string;
  provider?: string;
  inputTokens?: number;
  outputTokens?: number;
  costUsd?: number;
  latencyMs?: number;
}
```

承認チェーンは `.schnee/governance/<scopeKey>/approvals/<id>.json` に1ファイル1レコードで保存し、`prevHash` で連結する。検証は全件走査またはチェックポイントハッシュで行う。スコープは `scopeKey`（例: `org-<orgId>__repo-<repoId>`）でディレクトリを分ける。

## 10. ジョブ

```ts
type JobState = "pending" | "leased" | "running" | "succeeded" | "failed" | "dead_letter" | "canceled";

interface Job {
  schemaVersion: 1;
  id: string;              // jz_
  type: string;            // "learning.episode", "session.checkpoint", "index.update", ...
  idempotencyKey: string;
  // job由来の全書込（候補・知識・索引更新を含む）は (jobId, leaseFencingToken) を同一トランザクションで検証する
  payload: Record<string, unknown>;
  state: JobState;
  priority: number;
  attempts: number;
  maxAttempts: number;
  availableAt: string;
  leaseOwner?: string;
  leaseExpiresAt?: string;
  leaseFencingToken: number; // リース取得ごとに単調増加。完了/失敗の書込時に一致を要求し、旧ワーカーの結果を拒否する
  lastError?: string;
  createdAt: string;
  updatedAt: string;
}
```

## 11. セッション

```ts
interface SessionSnapshot {
  schemaVersion: 1;
  id: string;              // ss_
  sessionId: string;       // ses_
  trigger: "pre-compact" | "post-compact" | "session-end" | "idle" | "manual";
  sequence: number;        // 同一セッション・同一trigger内の単調増加連番
  createdAt: string;
  contentHash: string;     // 偶発的な破損検出用。真正性は署名付きマニフェストで別途
  client: { id: "claude-code" | "opencode" | "cli"; version: string };
  repo: { id: string; branch: string; worktree?: string; headCommit?: string; dirty?: boolean };
  scope: ScopeRef;                       // 共有・検索の認可に使う
  classification: "D0" | "D1" | "D2";    // 構成要素の最大区分
  task: { title: string; goal?: string; status: "in_progress" | "blocked" | "paused" | "done" };
  decisions: { text: string; basis: "fact" | "inference"; confidence: number; evidence?: string[] }[];
  openTasks: { text: string; blockedBy?: string }[];
  changedFiles: { path: string; state: "staged" | "unstaged" | "untracked" | "deleted" }[];
  skillsUsed: { id: string; version: number; status: SkillStatus }[];
  errors: { text: string; tried?: string[] }[];
  tests: { status: "passed" | "failed" | "unknown"; summary?: string };
  review: { status: "none" | "requested" | "approved" | "changes_requested"; notes?: string };
  knowledgeRefs: string[];
  nextSteps: string[];
  redaction: RedactionReport;
  clientSpecific?: Record<string, unknown>;
}
```

## 12. ポリシー

```ts
interface PolicyRecord {
  schemaVersion: 1;
  id: string;              // pol_
  scope: ScopeRef;
  name: string;
  rules: {
    riskOverrides?: Record<string, "R0" | "R1" | "R2">;
    approval?: { r0: "auto" | "review"; r1: "review" | "human"; r2: "human" };
    retention?: Record<string, string>;
    authorizedScopes?: ScopeRef[];
    networkAllowlist?: string[];
    redaction?: { detectors: string[]; customPatterns: string[] };
    model?: { provider?: string; model?: string; maxTokensPerJob?: number; maxCostPerDay?: number };
  };
  version: number;
  contentHash: string;
  classification: "D0" | "D1" | "D2";
  risk: "R0" | "R1" | "R2";
  approvalEpoch: number;
  createdAt: string;
  updatedAt: string;
}
```

## 13. 検索

```ts
type SearchDocumentKind = "knowledge" | "skill" | "session" | "commit" | "pr" | "review" | "diagnostic" | "test" | "code";

interface EffectivenessReport {
  schemaVersion: 1;
  knowledgeId: string;
  window: { from: string; to: string };
  uses: number;
  successAfterUse: number;
  recurrence: number;
  limitations: string;      // 因果を断定しない
}

interface SearchQuery {
  text: string;
  principal: Principal;   // 実行主体。scope は grant から解決する
  scope: ScopeRef;
  kinds?: SearchDocumentKind[];
  filters?: { paths?: string[]; tags?: string[]; since?: string; until?: string; status?: string[] };
  budgetTokens?: number;
  limit?: number;
  mode?: "auto" | "lexical" | "hybrid";
}

interface SearchHit {
  documentId: string;
  recordId: string;
  kind: SearchDocumentKind;
  rank: number;
  fusedScore: number;
  arms: { arm: string; rank: number }[];
  validity: { status: "active"; checkedAt: string };
  snippet: string;
}

interface SearchResult {
  query: string;
  plan: { arms: string[]; degraded: string[]; language: string; classification: string };
  hits: SearchHit[];
  noAnswer: boolean;
  noAnswerReason?: string;
  truncated: boolean;
  latencyMs: number;
}
```

## 14. 検証証跡

```ts
interface VerificationAttestation {
  schemaVersion: 1;
  id: string;              // vr_
  subject: {
    commit: string;          // 対象SHA
    treeHash: string;        // git rev-parse <commit>^{tree}
    dirty: boolean;
    worktreeDiffDigest?: string; // 未コミット差分のsha256（dirty時は必須）
    configDigest: string;    // 検証設定・コマンド定義のハッシュ
  };
  createdAt: string;
  environment: { os: string; arch: string; node: string; bun?: string; packageManager: string };
  toolVersions: Record<string, string>; // biome, tsc, vitest, openspec, lefthook...
  checks: {
    name: string;
    command: string;
    exitCode: number;
    durationMs: number;
    outputDigest: string;
  }[];
  result: "passed" | "failed";
  contentHash: string;
  signature?: { scheme: "git" | "sigstore" | "none"; keyId?: string; value?: string };
}
```

## 15. 保存レイアウト

```text
<repo>/
├── schnee.config.json            # Git
└── .schnee/
    ├── knowledge/<kind>/<id>/<version>.json # Git 正本（版ごとに不変・1ファイル）
    ├── skills/<skill-id>/                  # Git 正本（sk_ はバージョン単位）
    ├── policies/<id>.json                  # Git 正本
    ├── governance/<scopeKey>/
    │   ├── approvals/<id>.json             # Git 追記専用（scope別チェーン）
    │   ├── revocations/<id>.json           # Git 追記専用
    │   ├── manifests/<digest>.json        # 承認対象マニフェスト（内容固定）
    │   ├── pending/<id>.json              # 完了待ち（部分失敗時）
    │   ├── watermark.json                 # GovernanceWatermark（ローカル高点・信頼レベル）
    │   └── audit-head.json                # 水位ミラー（pushで共有）
    # 正本ref: refs/schnee/governance/<scopeKey>（CAS で追記、ブランチ切替に影響されない）
    ├── sessions/<id>/snapshot.json         # 明示共有時のみGit
    ├── verify/<sha>.json                   # Git（任意）
    ├── evaluation/                         # Git（任意）
    └── local/                              # gitignore 必須
        ├── schnee.db                       # SQLite (WAL)
        ├── backups/
        ├── exports/
        ├── logs/
        └── sessions/                       # ローカル生ログ
```

## 16. 受入条件

| ID | 条件 |
| --- | --- |
| DATA-AC-01 | 全レコード型がZodスキーマを持ち、不正レコードを拒否する。 |
| DATA-AC-02 | 同一内容のレコードが同一の `contentHash` を生む（決定的シリアライズ）。 |
| DATA-AC-03 | 未知の列挙値・フィールドは読み飛ばして処理を継続する。ただし `risk`、`capabilities`、`status`、`decision` など安全性に関わる未知値は fail closed（拒否、または最上位リスクとして扱う）とする。 |
| DATA-AC-04 | D3検出時にシークレットが永続化されない（テストシークレットで確認）。 |
| DATA-AC-05 | `.schnee/local/` が `.gitignore` で除外されている。 |
| DATA-AC-06 | 承認チェーンの改ざんを検出する。 |

## 17. 未決事項

- `repoId` の決定方法（リモートURL正規化の詳細）。
- 大規模イベントの圧縮・アーカイブ形式（P1）。
- Git LFS を使うか（初期は使わない）。
