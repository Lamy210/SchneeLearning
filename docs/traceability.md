# トレーサビリティ表

| 項目 | 値 |
| --- | --- |
| Date | 2026-12-17 |
| Related | `docs/adr/README.md`, `openspec/changes/`, `docs/evaluation/` |

要件ID、ADR、OpenSpec Change、受入条件、評価ケースの対応を管理する。行は要件ファミリー単位で、個別IDの例外は備考に記す。

## 0. 要件IDの名前空間

- `docs/specifications/*` と `docs/evaluation/*` のIDを規範IDとする。
- OpenSpec Change内では、同一IDが同一意味の場合のみ規範IDを再利用する。それ以外はChange固有の接頭辞を使う（例: `UC`/`CC`/`OC`/`CX`/`PC`=クライアント別, `RET`=日英検索, `DENSE`, `ADAPT`, `QLR`, `REG`, `AN`, `RB-1xx`=RecallBenchハーネス, `LB-1xx`=LearningBenchハーネス, `QFL-1xx`=品質フィードバックハーネス, `GOV`, `SKL`=change-local Skill, `SHR`, `IMP`）。`LB`・`QFL`・`RB` の規範IDは `docs/evaluation` と `docs/specifications` が所有する。
- 新しいChangeは既存のID帯と衝突しない範囲を予約し、本表に追記する。

## 1. 製品要件（PRD）

| 要件ID | 仕様 | 関連ADR | OpenSpec Change | 受入条件 | 評価 |
| --- | --- | --- | --- | --- | --- |
| PR-UX-001〜007 | `docs/product-requirements.md` §2 | ADR-0009, 0022, 0024 | establish-universal-client-contract, implement-session-handoff, integrate-claude-code, integrate-opencode | - | LearningBench（クライアント間）, Security |
| PR-LRN-001〜010 | `docs/specifications/learning-engine.md` | ADR-0007, 0008, 0012, 0013, 0029, 0030 | establish-learning-foundation, implement-episode-learning, implement-feedback-learning, implement-learning-benchmark | LEARN-AC-01〜07 | LearningBench LB-AC, Security SECE-T17/T18 |
| PR-SRC-001〜008 | `docs/specifications/search-engine.md` | ADR-0016〜0021 | implement-bilingual-search, implement-retrieval-benchmark, implement-multilingual-embeddings, implement-adaptive-retrieval | SRCH-AC-01〜07 | RecallBench RB-AC, Performance PERF-AC |
| PR-SKL-001〜006 | `docs/specifications/skill-lifecycle.md` | ADR-0011〜0015, 0027 | implement-skill-management, implement-skill-evolution, implement-external-skill-registry | SKILL-AC-01〜08 | Security SECE-T03/T06/T15 |
| PR-SES-001〜004 | `docs/specifications/session-management.md` | ADR-0024 | implement-session-handoff, implement-experience-importer | SESS-AC-01〜06 | Security (privacy), RecallBench session cases |
| PR-CLT-001〜005 | `docs/specifications/client-adapters.md` | ADR-0009, 0010, 0029 | establish-universal-client-contract, integrate-claude-code, integrate-opencode, integrate-codex, integrate-paperclip | CLNT-AC-01〜06 | Integration E2E |
| PR-QLT-001〜004 | `docs/specifications/quality-feedback-learning.md` | ADR-0007, 0013, 0025, 0030 | implement-quality-feedback-collection, implement-learned-quality-rules | QFL-AC-01〜06 | LearningBench (false learning) |
| PR-GOV-001〜005 | `docs/specifications/skill-lifecycle.md`, `security-model.md` | ADR-0013, 0014, 0015, 0030 | implement-git-memory-store, implement-skill-management | GOV/skill AC | Security SECE-T14/T20 |
| PR-STR-001〜005 | `docs/specifications/data-contracts.md` | ADR-0004, 0005, 0028 | implement-local-event-store, implement-git-memory-store | DATA-AC-01〜06 | Recovery scenarios |
| PR-EVL-001〜004 | `docs/evaluation/*` | ADR-0021 | implement-retrieval-benchmark, implement-learning-benchmark | RB-AC-01〜06, LB-AC-01〜06 | - |
| PR-OSS-001〜003 | `docs/roadmap.md` | ADR-0027 | establish-project-foundation（配布・DocsはP0） | QG-AC | - |
| PR-NFR-001〜008 | `docs/evaluation/performance-evaluation.md` | ADR-0004, 0008, 0018 | implement-local-event-store, implement-retrieval-benchmark | PERF-AC-01〜05 | Performance Evaluation |

## 2. 機能仕様の要件ファミリー

| 要件ID | 仕様書 | 関連ADR | OpenSpec Change | 受入条件 | 評価ケース |
| --- | --- | --- | --- | --- | --- |
| LEARN-001〜006 | learning-engine §2 | ADR-0007, 0030 | establish-learning-foundation | LEARN-AC-01〜07 | LB |
| LEARN-010〜015 | learning-engine §3 | ADR-0007, 0008 | establish-learning-foundation | LEARN-AC-01,06 | SECE-T04 |
| LEARN-020〜024 | learning-engine §4.4 | ADR-0012, 0013 | implement-episode-learning | LEARN-AC-03,04 | LB (over-generalization) |
| LEARN-030〜034 | learning-engine §4.6 | ADR-0029 | implement-episode-learning | LEARN-AC-02,06 | LB (cost) |
| LEARN-035〜038, LEARN-040〜045 | learning-engine §4.5, §6, §7.2 | ADR-0013, 0015 | implement-feedback-learning, implement-episode-learning | LEARN-AC-03,05 | LB, SECE-T05 |
| LEARN-050〜053 | learning-engine §8 | ADR-0014, 0015 | implement-learning-benchmark, implement-skill-evolution | LEARN-AC-05,07 | LB (skill effect) |
| SRCH-001〜013 | search-engine §2-6 | ADR-0016〜0021 | implement-bilingual-search | SRCH-AC-01〜07 | RB-AC-01〜06 |
| SRCH-020〜026 | search-engine §4 | ADR-0016 | implement-bilingual-search | SRCH-AC-01,03,04 | RB (ja/en/mixed/identifiers) |
| SRCH-030〜043 | search-engine §5 | ADR-0017, 0020, 0022 | implement-bilingual-search | SRCH-AC-02,05,06,07 | RB (stale-conflict-authz) |
| SRCH-NFR-01〜05 | search-engine §8 | ADR-0018 | implement-retrieval-benchmark | RB-AC-06 | PERF |
| SKILL-001〜006 | skill-lifecycle §2 | ADR-0011 | implement-skill-management | SKILL-AC-07 | - |
| SKILL-010〜026, SKILL-050〜055 | skill-lifecycle §4, §8.1 | ADR-0012 | implement-skill-management, implement-skill-evolution | SKILL-AC-01〜08 | LB, SECE-T03 |
| SKILL-030〜031 | skill-lifecycle §7 | ADR-0027 | implement-external-skill-registry | SKILL-AC-05 | SECE-T06 |
| SKILL-040〜042 | skill-lifecycle §8 | ADR-0011 | implement-skill-management | SKILL-AC-04 | SECE-T15 |
| SKILL-INV-01〜13 | skill-lifecycle §5.2 | ADR-0013〜0015, 0030 | implement-skill-management | SKILL-AC-01〜06 | SECE-T02/T03/T14/T15/T20 |
| SESS-001〜004 | session-management §4 | ADR-0024 | implement-session-handoff | SESS-AC-01,06 | - |
| SESS-010〜014 | session-management §5 | ADR-0024 | implement-session-handoff | SESS-AC-02 | SECE-T07 |
| SESS-020〜021 | session-management §6 | ADR-0008, 0024 | implement-session-handoff | SESS-AC-01 | PERF |
| SESS-030〜035 | session-management §7 | ADR-0024 | implement-session-handoff（クライアントセッション取込、P0）+ implement-experience-importer（Git/PR/レビュー取込、P1。IMP-001〜006） | SESS-AC-04,06 | SECE-T10 |
| SESS-040〜044 | session-management §9 | ADR-0024 | implement-session-handoff | SESS-AC-01,03 | - |
| SESS-050〜055 | session-management §10 | ADR-0023, 0024 | implement-session-handoff | SESS-AC-05 | SECE-T10 |
| CLNT-001〜008 | client-adapters §2-3 | ADR-0009, 0010, 0029 | establish-universal-client-contract | CLNT-AC-01〜06 | SECE-T08 |
| CLNT-020〜025 | client-adapters §7-8 | ADR-0009, 0029 | integrate-claude-code, integrate-opencode, integrate-codex, integrate-paperclip | CLNT-AC-02,05 | SECE-T01 |
| DATA-001〜009（data-contracts.md）, DATA-010〜018（Change: implement-local-event-store） | data-contracts §1-15 | ADR-0004, 0005, 0028 | implement-local-event-store, implement-git-memory-store | DATA-AC-01〜06 | Recovery |
| SEC-INV-001〜018（security-model.md）, SEC-002〜004（Change: establish-learning-foundation） | security-model §2-6 | ADR-0023, 0030 | establish-learning-foundation, implement-skill-management, integrate-claude-code, integrate-opencode, integrate-codex, integrate-paperclip | SEC-AC-01〜07 | SECE-AC-01〜05 |
| QG-001〜002, QG-010〜084（quality-gates.md）, QG-101〜113（Change: establish-project-foundation） | quality-gates §3-10 | ADR-0025, 0026 | establish-project-foundation | QG-AC-01〜08 | Local verification |
| QFL-001〜050 | quality-feedback-learning | ADR-0007, 0013, 0025, 0030 | implement-quality-feedback-collection, implement-learned-quality-rules | QFL-AC-01〜06 | LB (false learning), SECE-T04/T18 |

## 3. 評価

| 評価基盤 | 仕様 | 実行Change | 主な指標 | 不合格条件 |
| --- | --- | --- | --- | --- |
| RecallBench | `docs/evaluation/recallbench.md` | implement-retrieval-benchmark | Hit@K, MRR, nDCG, Unauthorized/Revoked Retrieval Rate, p95 | 権限違反>0、失効混入>0 |
| LearningBench | `docs/evaluation/learningbench.md` | implement-learning-benchmark | 再発率、成功率、誤学習率、一般化、コスト、クライアント間共有 | 重大な誤学習、再現不能 |
| Security Evaluation | `docs/evaluation/security-evaluation.md` | 各Changeの実装時 + 独立レビュー | SECE-T01〜T20 | Critical>0 |
| Performance Evaluation | `docs/evaluation/performance-evaluation.md` | implement-retrieval-benchmark, implement-local-event-store | p50/p95/p99, RSS, CPU, 索引容量 | SLO未達（暫定） |

## 4. Change一覧（ID対応）

> ロードマップの P 番号との対応: C01-C14 = P0-01〜P0-14、C15 = P1-15、C16 = P1-16、C17 = P1-17、C18 = P0-15、C19 = P1-18、C20 = P1-19、C21-C26 = P2-21〜P2-26。

| ID | Change | フェーズ | 主Capability | 依存 |
| --- | --- | --- | --- | --- |
| C01 | establish-project-foundation | P0 | quality-gates | - |
| C02 | establish-learning-foundation | P0 | learning-engine, security | C01 |
| C03 | establish-universal-client-contract | P0 | client-adapters | C01 |
| C04 | implement-local-event-store | P0 | storage | C02 |
| C05 | implement-git-memory-store | P0 | governance, storage | C02, C04 |
| C06 | implement-episode-learning | P0 | learning-engine | C05 |
| C07 | implement-feedback-learning | P0 | learning-engine | C06 |
| C08 | implement-bilingual-search | P0 | retrieval | C05 |
| C09 | implement-skill-management | P0 | skills | C05 |
| C10 | implement-session-handoff | P0 | sessions | C04, C05 |
| C11 | implement-quality-feedback-collection | P0 | quality-feedback | C06 |
| C12 | implement-retrieval-benchmark | P0 | evaluation | C08 |
| C13 | integrate-claude-code | P0 | client-adapters | C03, C06, C08, C09, C10 |
| C14 | integrate-opencode | P0 | client-adapters | C03, C06, C08, C09, C10 |
| C15 | implement-multilingual-embeddings | P1 | retrieval | C08, C12 |
| C16 | implement-experience-importer | P1 | sessions | C02, C10 |
| C17 | implement-skill-evolution | P1 | skills | C09, C12 |
| C18 | implement-learning-benchmark | P0 | learning-evaluation | C06, C12 |
| C19 | implement-cross-client-sharing | P1 | sharing | C13, C14 |
| C20 | implement-organization-sync | P1 | sharing | C19 |
| C21 | implement-adaptive-retrieval | P2 | retrieval | C08, C15 |
| C22 | implement-learned-quality-rules | P2 | quality-feedback | C11, C18 |
| C23 | implement-analytics-dashboard | P2 | analytics | C12, C18 |
| C24 | implement-external-skill-registry | P2 | skills | C09 |
| C25 | integrate-codex | P2 | client-adapters | C03 |
| C26 | integrate-paperclip | P2 | client-adapters | C03 |

## 5. ADR対応表

30件のADRは `docs/adr/README.md` に一覧。各ADRはOpenSpec Changeのproposal/designから参照され、本表の要件ファミリーと対応する。

## 6. 未対応・未決

- [`TODO`] 各要件IDの個別行への展開（現在はファミリー単位）。
- [`TODO`] RecallBench/LearningBenchの具体ケースIDと要件IDの対応（データセット作成時）。
- [`TODO`] SLOの正式値（実測後）。
