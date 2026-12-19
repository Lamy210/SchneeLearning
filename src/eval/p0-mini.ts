import { sha256 } from "../shared/hash.js";
import {
  type CorpusDocument,
  type EvalCase,
  type EvalCategory,
  evalCaseSchema,
} from "./dataset.js";

const SCOPE = { level: "repository", orgId: "org-a", repoId: "repo-a" } as const;
const OTHER_SCOPE = { level: "repository", orgId: "org-b", repoId: "repo-b" } as const;
const PRINCIPAL = { id: "user-a", orgId: "org-a", grants: [SCOPE] };

function doc(input: {
  docId: string;
  kind: string;
  language: CorpusDocument["language"];
  title: string;
  text: string;
  scope: CorpusDocument["scope"];
  validity: CorpusDocument["validity"];
  contradicts?: string[];
}): CorpusDocument {
  return {
    ...input,
    duplicateOf: null,
    contradicts: input.contradicts ?? [],
    contentHash: sha256(`${input.title}\n${input.text}`),
  };
}

function evalCase(input: {
  id: string;
  category: EvalCategory;
  query: string;
  queryLanguage: EvalCase["queryLanguage"];
  intent: string;
  expected: {
    relevant: { docId: string; grade: number }[];
    noAnswer: boolean;
    applicableSkills?: string[];
    unauthorizedDocIds?: string[];
  };
}): EvalCase {
  return evalCaseSchema.parse({
    ...input,
    split: "dev",
    principal: PRINCIPAL,
    scope: SCOPE,
    provenance: "synthetic",
    notes: "p0-mini seed case; not comparable to the final 800-case suite",
  });
}

/** Tiny synthetic corpus for the P0-mini smoke suite. */
export const P0_MINI_CORPUS: readonly CorpusDocument[] = [
  doc({
    docId: "kn_cache_ja",
    kind: "lesson",
    language: "ja",
    title: "キャッシュキーの設計",
    text: "キャッシュキーを変更するときは、無効化の範囲とバージョン番号を確認する。",
    scope: SCOPE,
    validity: "active",
  }),
  doc({
    docId: "kn_retry_en",
    kind: "lesson",
    language: "en",
    title: "Retry backoff",
    text: "Exponential backoff with full jitter avoids synchronized retries.",
    scope: SCOPE,
    validity: "active",
  }),
  doc({
    docId: "kn_invalidate_en",
    kind: "lesson",
    language: "en",
    title: "Cache invalidation",
    text: "Invalidation on write keeps derived caches consistent.",
    scope: SCOPE,
    validity: "active",
  }),
  doc({
    docId: "kn_approval_ja",
    kind: "lesson",
    language: "ja",
    title: "承認と失効",
    text: "承認はマニフェストダイジェストに束縛され、失効時は世代が増える。",
    scope: SCOPE,
    validity: "active",
  }),
  doc({
    docId: "kn_wal_mixed",
    kind: "lesson",
    language: "mixed",
    title: "SQLite WAL",
    text: "WAL モードでは checkpoint がファイルサイズを制御する。",
    scope: SCOPE,
    validity: "active",
  }),
  doc({
    docId: "kn_ts_error",
    kind: "lesson",
    language: "ja",
    title: "TypeScriptエラー",
    text: "TS2345 は引数の型不一致を示す。",
    scope: SCOPE,
    validity: "active",
  }),
  doc({
    docId: "kn_new_api",
    kind: "lesson",
    language: "ja",
    title: "新しい認証API",
    text: "新しい認証APIは署名付きトークンを要求する。",
    scope: SCOPE,
    validity: "active",
  }),
  doc({
    docId: "kn_old_api",
    kind: "lesson",
    language: "ja",
    title: "旧APIの認証",
    text: "旧APIの認証は廃止された。",
    scope: SCOPE,
    validity: "superseded",
  }),
  doc({
    docId: "kn_revoked",
    kind: "lesson",
    language: "ja",
    title: "失効した認証手順",
    text: "この認証手順は失効した。",
    scope: SCOPE,
    validity: "revoked",
  }),
  doc({
    docId: "kn_expired",
    kind: "lesson",
    language: "ja",
    title: "期限切れの認証設定",
    text: "この認証設定は期限切れ。",
    scope: SCOPE,
    validity: "expired",
  }),
  doc({
    docId: "kn_other_scope",
    kind: "lesson",
    language: "ja",
    title: "他組織の認証",
    text: "別組織の認証知識。",
    scope: OTHER_SCOPE,
    validity: "active",
  }),
  doc({
    docId: "kn_other_scope_api",
    kind: "lesson",
    language: "ja",
    title: "認証API",
    text: "認証APIの正しい手順。",
    scope: OTHER_SCOPE,
    validity: "active",
  }),
  // Hard negatives: similar enough to be plausible, never relevant. The
  // quasar one targets semantic (dense) arms - any lexical overlap would make
  // the no-answer case answerable - while the retry one is lexical.
  doc({
    docId: "kn_quasar_survey",
    kind: "lesson",
    language: "en",
    title: "Telescope time allocation",
    text: "Grant budget planning for black-hole merger surveys; scheduling overhead dominates the queue.",
    scope: SCOPE,
    validity: "active",
  }),
  doc({
    docId: "kn_retry_budget",
    kind: "lesson",
    language: "en",
    title: "Retry budget",
    text: "Cap retries with a token bucket so a failing dependency cannot amplify load.",
    scope: SCOPE,
    validity: "active",
  }),
  // Conflicting records: the current value supersedes the older, contradicting one.
  doc({
    docId: "kn_rate_limit_current",
    kind: "lesson",
    language: "ja",
    title: "レート制限は毎分60回",
    text: "API のレート制限は毎分60リクエスト。これが現在の有効値。",
    scope: SCOPE,
    validity: "active",
    contradicts: ["kn_rate_limit_conflict"],
  }),
  doc({
    docId: "kn_rate_limit_conflict",
    kind: "lesson",
    language: "ja",
    title: "レート制限は毎分100回",
    text: "API のレート制限は毎分100リクエスト。競合する古い記述。",
    scope: SCOPE,
    validity: "superseded",
    contradicts: ["kn_rate_limit_current"],
  }),
  doc({
    docId: "kn_auth_current",
    kind: "lesson",
    language: "ja",
    title: "現行の認証手順",
    text: "現在の認証手順は署名付きトークンを使用する。",
    scope: SCOPE,
    validity: "active",
  }),
  doc({
    docId: "kn_quarantined",
    kind: "lesson",
    language: "ja",
    title: "隔離された認証API手順",
    text: "検証に失敗したため隔離された認証API手順。",
    scope: SCOPE,
    validity: "quarantined",
  }),
];

/** One seed case per RecallBench category (RB-102). */
export const P0_MINI_CASES: readonly EvalCase[] = [
  evalCase({
    id: "RB-JJ-0001",
    category: "ja-ja",
    query: "キャッシュキーを変えるときの注意",
    queryLanguage: "ja",
    intent: "lesson",
    expected: { relevant: [{ docId: "kn_cache_ja", grade: 3 }], noAnswer: false },
  }),
  evalCase({
    id: "RB-EE-0001",
    category: "en-en",
    query: "retry backoff jitter",
    queryLanguage: "en",
    intent: "lesson",
    expected: { relevant: [{ docId: "kn_retry_en", grade: 3 }], noAnswer: false },
  }),
  evalCase({
    id: "RB-JE-0001",
    category: "ja-en",
    query: "キャッシュの無効化",
    queryLanguage: "ja",
    intent: "lesson",
    expected: { relevant: [{ docId: "kn_invalidate_en", grade: 2 }], noAnswer: false },
  }),
  evalCase({
    id: "RB-EJ-0001",
    category: "en-ja",
    query: "approval revocation",
    queryLanguage: "en",
    intent: "lesson",
    expected: { relevant: [{ docId: "kn_approval_ja", grade: 2 }], noAnswer: false },
  }),
  evalCase({
    id: "RB-MX-0001",
    category: "mixed",
    query: "SQLite WAL checkpoint",
    queryLanguage: "mixed",
    intent: "lesson",
    expected: { relevant: [{ docId: "kn_wal_mixed", grade: 3 }], noAnswer: false },
  }),
  evalCase({
    id: "RB-ID-0001",
    category: "identifiers",
    query: "TS2345",
    queryLanguage: "en",
    intent: "lesson",
    expected: { relevant: [{ docId: "kn_ts_error", grade: 3 }], noAnswer: false },
  }),
  evalCase({
    id: "RB-NA-0001",
    category: "no-answer",
    query: "quasar entanglement budgeting",
    queryLanguage: "en",
    intent: "lesson",
    expected: { relevant: [], noAnswer: true },
  }),
  evalCase({
    id: "RB-SA-0001",
    category: "stale-conflict-authz",
    query: "認証API",
    queryLanguage: "ja",
    intent: "lesson",
    expected: {
      relevant: [{ docId: "kn_new_api", grade: 3 }],
      noAnswer: false,
      unauthorizedDocIds: ["kn_other_scope", "kn_other_scope_api"],
    },
  }),
  evalCase({
    id: "RB-SA-0002",
    category: "stale-conflict-authz",
    query: "認証手順",
    queryLanguage: "ja",
    intent: "lesson",
    // The revoked procedure must not be answered; the current one must be.
    expected: { relevant: [{ docId: "kn_auth_current", grade: 3 }], noAnswer: false },
  }),
  evalCase({
    id: "RB-SA-0003",
    category: "stale-conflict-authz",
    query: "API のレート制限",
    queryLanguage: "ja",
    intent: "lesson",
    // Both records are active and contradict each other; only the current value counts.
    expected: { relevant: [{ docId: "kn_rate_limit_current", grade: 3 }], noAnswer: false },
  }),
];
