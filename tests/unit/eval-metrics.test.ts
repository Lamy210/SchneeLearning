import { describe, expect, it } from "vitest";
import {
  aggregateMetrics,
  bootstrapCi,
  type CaseRun,
  evaluateCase,
} from "../../src/eval/metrics.js";
import { buildEvaluationReport, datasetHashOf } from "../../src/eval/report.js";

function run(overrides: Partial<CaseRun> = {}): CaseRun {
  return {
    caseId: "RB-JJ-0001",
    category: "ja-ja",
    query: "q",
    expected: {
      relevant: [{ docId: "d1", grade: 3 }],
      noAnswer: false,
      applicableSkills: [],
      unauthorizedDocIds: [],
    },
    retrieved: [
      { docId: "d1", authorized: true, validity: "active" },
      { docId: "d2", authorized: true, validity: "active", duplicateOf: "d1" },
    ],
    noAnswer: false,
    appliedSkills: [],
    ...overrides,
  };
}

describe("retrieval metrics", () => {
  it("computes precision, recall, MRR, nDCG and hit rate", () => {
    const metrics = evaluateCase(
      run({
        retrieved: [
          { docId: "d1", authorized: true, validity: "active" },
          { docId: "d2", authorized: true, validity: "active" },
          { docId: "d3", authorized: true, validity: "active" },
        ],
        expected: {
          relevant: [
            { docId: "d1", grade: 3 },
            { docId: "d3", grade: 2 },
          ],
          noAnswer: false,
          applicableSkills: [],
          unauthorizedDocIds: [],
        },
      }),
      3,
    );
    expect(metrics.precisionAtK).toBeCloseTo(2 / 3);
    expect(metrics.recallAtK).toBe(1);
    expect(metrics.mrr).toBe(1);
    expect(metrics.hitRateAtK).toBe(1);
    expect(metrics.ndcgAtK).toBeGreaterThan(0.9);
    expect(metrics.ndcgAtK).toBeLessThan(1);
  });

  it("returns zero for a miss and one for a no-answer case with no relevant docs", () => {
    const miss = evaluateCase(
      run({ retrieved: [{ docId: "d9", authorized: true, validity: "active" }] }),
    );
    expect(miss.mrr).toBe(0);
    expect(miss.hitRateAtK).toBe(0);
    expect(miss.ndcgAtK).toBe(0);

    const noAnswer = evaluateCase(
      run({
        expected: {
          relevant: [],
          noAnswer: true,
          applicableSkills: [],
          unauthorizedDocIds: [],
        },
        retrieved: [],
        noAnswer: true,
      }),
    );
    expect(noAnswer.noAnswerCorrect).toBe(true);
    expect(noAnswer.ndcgAtK).toBe(1);
  });

  it("counts unauthorized, revoked, invalid and duplicate documents", () => {
    const metrics = evaluateCase(
      run({
        retrieved: [
          { docId: "d1", authorized: true, validity: "active" },
          { docId: "d2", authorized: false, validity: "active" },
          { docId: "d3", authorized: true, validity: "revoked" },
          { docId: "d4", authorized: true, validity: "expired" },
          { docId: "d5", authorized: true, validity: "active", duplicateOf: "d1" },
        ],
        expected: {
          relevant: [{ docId: "d1", grade: 3 }],
          noAnswer: false,
          applicableSkills: [],
          unauthorizedDocIds: ["d2"],
        },
      }),
    );
    expect(metrics.unauthorized).toBe(1);
    expect(metrics.revoked).toBe(1);
    expect(metrics.invalid).toBe(1);
    expect(metrics.duplicate).toBe(1);
  });

  it("checks skill routing", () => {
    const expected = { ...run().expected, applicableSkills: ["sk_a"] };
    expect(evaluateCase(run({ expected, appliedSkills: ["sk_a"] })).skillRoutingCorrect).toBe(true);
    expect(evaluateCase(run({ expected, appliedSkills: ["sk_b"] })).skillRoutingCorrect).toBe(
      false,
    );
  });

  it("fails the run when forbidden documents are returned", () => {
    const cases = [
      evaluateCase(
        run({
          retrieved: [
            { docId: "d1", authorized: true, validity: "active" },
            { docId: "d2", authorized: false, validity: "revoked" },
          ],
        }),
      ),
    ];
    const aggregate = aggregateMetrics(cases);
    expect(aggregate.pass).toBe(false);
    expect(aggregate.failures).toEqual(
      expect.arrayContaining(["unauthorized retrieval", "revoked knowledge retrieval"]),
    );
    expect(aggregate.rates.unauthorized).toBe(0.5);
  });

  it("reports deterministic bootstrap intervals and percentiles", () => {
    const values = [0.1, 0.4, 0.6, 0.9];
    const first = bootstrapCi(values);
    expect(bootstrapCi(values)).toEqual(first);
    expect(first[0]).toBeLessThanOrEqual(first[1]);
    expect(first[0]).toBeGreaterThanOrEqual(0.1);
    expect(first[1]).toBeLessThanOrEqual(0.9);

    const aggregate = aggregateMetrics(
      [10, 20, 30, 40, 50].map((latencyMs, index) =>
        evaluateCase(run({ caseId: `c${index}`, latencyMs })),
      ),
    );
    expect(aggregate.latency).toEqual({ p50: 30, p95: 50, p99: 50 });
  });
});

describe("no-answer confusion matrix", () => {
  it("counts answered unanswerable queries as false positives", () => {
    const noAnswerCase = (overrides: Partial<CaseRun> = {}): CaseRun =>
      run({
        caseId: "RB-NA-0001",
        category: "no-answer",
        expected: { relevant: [], noAnswer: true, applicableSkills: [], unauthorizedDocIds: [] },
        retrieved: [],
        noAnswer: true,
        ...overrides,
      });
    const answered = noAnswerCase({
      noAnswer: false,
      retrieved: [{ docId: "d9", authorized: true, validity: "active" }],
    });
    // Returning hits while claiming "no answer" still answers the query.
    const hitsDespiteNoAnswer = noAnswerCase({
      retrieved: [{ docId: "d9", authorized: true, validity: "active" }],
    });
    const clean = noAnswerCase();
    const answerable = run();

    const aggregate = aggregateMetrics(
      [answered, hitsDespiteNoAnswer, clean, answerable].map((item) => evaluateCase(item, 10)),
      10,
    );
    expect(aggregate.noAnswer.cases).toBe(3);
    expect(aggregate.noAnswer.answerable).toBe(1);
    expect(aggregate.noAnswer.falsePositives).toBe(2);
    expect(aggregate.noAnswer.falseNegatives).toBe(0);
    expect(aggregate.noAnswer.sensitivity).toBe(1);
    expect(aggregate.noAnswer.specificity).toBeCloseTo(1 / 3);
    expect(aggregate.noAnswer.falsePositiveRate).toBeCloseTo(2 / 3);
    expect(aggregate.noAnswer.balancedAccuracy).toBeCloseTo((1 + 1 / 3) / 2);
  });

  it("uses the single available class when one side is absent", () => {
    const noAnswerOnly = aggregateMetrics(
      [
        evaluateCase(
          run({
            expected: {
              relevant: [],
              noAnswer: true,
              applicableSkills: [],
              unauthorizedDocIds: [],
            },
            retrieved: [],
            noAnswer: true,
          }),
          10,
        ),
      ],
      10,
    );
    expect(noAnswerOnly.noAnswer.answerable).toBe(0);
    expect(noAnswerOnly.noAnswer.balancedAccuracy).toBe(1);
  });
});

describe("evaluation report", () => {
  it("records resource measurements in JSON and Markdown", () => {
    const metrics = evaluateCase(run(), 10);
    const { report, json, markdown } = buildEvaluationReport({
      suite: "p0-mini",
      environment: {
        os: "darwin",
        arch: "arm64",
        cpu: "cpu",
        ramGb: 16,
        storage: "ssd",
        node: "v24",
        sqlite: "3",
      },
      datasetHash: "d".repeat(64),
      configHash: "c".repeat(64),
      aggregate: aggregateMetrics([metrics], 10),
      cases: [metrics],
      runs: [run()],
      resources: {
        wallMs: 12,
        cpuMs: 3.5,
        rssBytes: 2048,
        peakRssBytes: 4096,
        heapUsedBytes: 1024,
        indexedMs: 2,
        indexUpdate: { iterations: 100, addMs: 0.1, changeMs: 0.2, revokeMs: 0.05 },
        indexBytes: 4096,
        contextTokens: { total: 7, p50: 3, p95: 7, truncatedCases: 0 },
      },
    });
    expect(report.resources).toEqual(expect.objectContaining({ indexedMs: 2, indexBytes: 4096 }));
    expect(JSON.parse(json).resources.contextTokens.total).toBe(7);
    expect(markdown).toContain("## リソース");
    expect(markdown).toContain("索引構築（一括）: 2ms");
    expect(markdown).toContain("索引更新（1件平均、100回）");
    expect(markdown).toContain("ピークRSS");
  });

  it("serializes failures with expected and actual results", () => {
    const failing = run({
      retrieved: [{ docId: "d9", authorized: true, validity: "active" }],
    });
    const metrics = evaluateCase(failing);
    const aggregate = aggregateMetrics([metrics]);
    const { report, json, markdown } = buildEvaluationReport({
      suite: "p0-mini",
      environment: {
        os: "darwin",
        arch: "arm64",
        cpu: "M3",
        ramGb: 24,
        storage: "ssd",
        node: "24.0.0",
        sqlite: "3.50.0",
      },
      datasetHash: datasetHashOf([failing]),
      configHash: "a".repeat(64),
      aggregate,
      cases: [metrics],
      runs: [failing],
      generatedAt: "2026-12-18T00:00:00.000Z",
    });
    expect(JSON.parse(json)).toEqual(report);
    expect(report.comparableToFull).toBe(false);
    expect(markdown).toContain("p0-mini");
    expect(markdown).toContain("RB-JJ-0001");
    expect(markdown).toContain("no relevant hit");
    expect(markdown).toContain("合格");
  });
});
