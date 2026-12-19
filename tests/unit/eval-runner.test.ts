import { describe, expect, it } from "vitest";
import { corpusDocumentSchema, validateSuite } from "../../src/eval/dataset.js";
import { P0_MINI_CASES, P0_MINI_CORPUS } from "../../src/eval/p0-mini.js";
import { runRecallBench } from "../../src/eval/runner.js";
import { migrate, openDatabase } from "../../src/memory/local/db.js";
import { SearchEngine } from "../../src/retrieval/engine.js";

function bench() {
  const db = openDatabase(":memory:");
  migrate(db);
  const result = runRecallBench({
    engine: new SearchEngine(db),
    cases: P0_MINI_CASES,
    corpus: P0_MINI_CORPUS,
    k: 10,
  });
  return { db, result };
}

describe("P0-mini RecallBench", () => {
  it("validates the suite and labels it not comparable to the full set", () => {
    const suite = validateSuite(P0_MINI_CASES, { suite: "p0-mini" });
    expect(suite.categoriesPresent).toHaveLength(8);
    expect(suite.comparableToFull).toBe(false);
  });

  it("runs every case without forbidden retrievals", () => {
    const { db, result } = bench();
    try {
      expect(result.aggregate.caseCount).toBe(P0_MINI_CASES.length);
      expect(result.aggregate.pass).toBe(true);
      expect(result.aggregate.rates).toEqual(
        expect.objectContaining({ unauthorized: 0, revoked: 0, invalid: 0 }),
      );
    } finally {
      db.close();
    }
  });

  it("finds identifier knowledge through the exact arm", () => {
    const { db, result } = bench();
    try {
      const identified = result.runs.find((run) => run.caseId === "RB-ID-0001");
      expect(identified?.retrieved.map((doc) => doc.docId)).toContain("kn_ts_error");
    } finally {
      db.close();
    }
  });

  it("never returns out-of-scope, revoked, superseded or expired knowledge", () => {
    const { db, result } = bench();
    try {
      const retrieved = new Set(
        result.runs.flatMap((run) => run.retrieved.map((doc) => doc.docId)),
      );
      for (const forbidden of [
        "kn_other_scope",
        "kn_other_scope_api",
        "kn_revoked",
        "kn_old_api",
        "kn_expired",
        "kn_quarantined",
      ]) {
        expect(retrieved.has(forbidden)).toBe(false);
      }
    } finally {
      db.close();
    }
  });

  it("reports no-answer accuracy, false positives and false negatives", () => {
    const { db, result } = bench();
    try {
      // Same definitions as aggregateMetrics: unanswerable = no relevant docs,
      // answered = not noAnswer or any hit returned.
      const unanswerable = result.runs.filter((run) => run.expected.relevant.length === 0);
      expect(unanswerable.length).toBeGreaterThan(0);
      const falsePositives = unanswerable.filter(
        (run) => !run.noAnswer || run.retrieved.length > 0,
      ).length;
      // The P0-mini set currently answers every unanswerable case correctly.
      expect(falsePositives).toBe(0);
      expect(result.aggregate.noAnswer.cases).toBe(unanswerable.length);
      expect(result.aggregate.noAnswer.falsePositives).toBe(falsePositives);
      expect(result.aggregate.noAnswer.falsePositiveRate).toBe(
        falsePositives / unanswerable.length,
      );
      expect(result.aggregate.noAnswer.specificity).toBe(1 - falsePositives / unanswerable.length);
      // Every false negative is an answerable case the engine left unanswered.
      const missed = result.runs.filter(
        (run) => run.expected.relevant.length > 0 && run.noAnswer && run.retrieved.length === 0,
      );
      expect(result.aggregate.noAnswer.falseNegatives).toBe(missed.length);
      const correct = result.runs.filter((run) => run.expected.noAnswer === run.noAnswer).length;
      expect(result.aggregate.mean.noAnswerAccuracy).toBe(correct / result.runs.length);
    } finally {
      db.close();
    }
  });

  it("is deterministic for the same corpus, cases and clock", () => {
    // A fresh index per run: no state may leak from one run into the next.
    const once = () => {
      const db = openDatabase(":memory:");
      migrate(db);
      try {
        return runRecallBench({
          engine: new SearchEngine(db),
          cases: P0_MINI_CASES,
          corpus: P0_MINI_CORPUS,
          k: 10,
          now: () => 0,
        });
      } finally {
        db.close();
      }
    };
    const first = once();
    const second = once();
    expect(second.metrics).toEqual(first.metrics);
    expect(second.aggregate).toEqual(first.aggregate);
    expect(second.runs.map((run) => run.retrieved)).toEqual(first.runs.map((run) => run.retrieved));
  });

  it("records indexing time and context tokens", () => {
    const { db, result } = bench();
    try {
      expect(result.indexedMs).toBeGreaterThanOrEqual(0);
      for (const run of result.runs) {
        expect(run.contextTokens).toBeGreaterThanOrEqual(0);
      }
      // The no-answer case delivers no context.
      expect(result.runs.find((run) => run.caseId === "RB-NA-0001")?.contextTokens).toBe(0);
    } finally {
      db.close();
    }
  });

  it("returns no answer for an absent topic", () => {
    const { db, result } = bench();
    try {
      const noAnswer = result.runs.find((run) => run.caseId === "RB-NA-0001");
      expect(noAnswer?.noAnswer).toBe(true);
      expect(noAnswer?.retrieved).toHaveLength(0);
    } finally {
      db.close();
    }
  });

  it("covers hard negatives and stale, revoked, conflicting and unauthorized knowledge", () => {
    // Pinned sizes: deleting a case or document must fail here.
    expect(P0_MINI_CASES).toHaveLength(10);
    expect(P0_MINI_CORPUS).toHaveLength(18);
    for (const document of P0_MINI_CORPUS) {
      expect(corpusDocumentSchema.safeParse(document).success, document.docId).toBe(true);
    }
    const corpus = new Map(P0_MINI_CORPUS.map((document) => [document.docId, document]));
    expect(corpus.size).toBe(P0_MINI_CORPUS.length);
    // Every reference resolves to a document.
    for (const item of P0_MINI_CASES) {
      for (const docId of [
        ...item.expected.relevant.map((entry) => entry.docId),
        ...item.expected.unauthorizedDocIds,
      ]) {
        expect(corpus.has(docId), `${item.id}: ${docId}`).toBe(true);
      }
    }
    for (const document of P0_MINI_CORPUS) {
      for (const docId of document.contradicts) {
        expect(corpus.has(docId), `${document.docId}: ${docId}`).toBe(true);
      }
    }
    // Every validity state is represented so the invalid-knowledge rates are exercised.
    for (const validity of ["active", "superseded", "revoked", "expired", "quarantined"]) {
      expect(
        [...corpus.values()].some((document) => document.validity === validity),
        validity,
      ).toBe(true);
    }
    // Unauthorized knowledge is expected, not merely present in the corpus.
    expect(P0_MINI_CASES.some((item) => item.expected.unauthorizedDocIds.length > 0)).toBe(true);
    // The conflicting pair is symmetric, the older record is superseded (so a
    // hit on it fails the suite), and the case expects only the current record.
    expect(corpus.get("kn_rate_limit_current")?.contradicts).toEqual(["kn_rate_limit_conflict"]);
    expect(corpus.get("kn_rate_limit_conflict")?.contradicts).toEqual(["kn_rate_limit_current"]);
    expect(corpus.get("kn_rate_limit_conflict")?.validity).toBe("superseded");
    expect(
      P0_MINI_CASES.find((item) => item.id === "RB-SA-0003")?.expected.relevant.map(
        (entry) => entry.docId,
      ),
    ).toEqual(["kn_rate_limit_current"]);
    // The revoked procedure is replaced by the current one, never answered itself.
    expect(
      P0_MINI_CASES.find((item) => item.id === "RB-SA-0002")?.expected.relevant.map(
        (entry) => entry.docId,
      ),
    ).toEqual(["kn_auth_current"]);
    // Hard negatives are active and in scope, yet never expected as relevant.
    for (const hardNegative of ["kn_quasar_survey", "kn_retry_budget"]) {
      expect(corpus.get(hardNegative)?.validity).toBe("active");
      expect(corpus.get(hardNegative)?.scope).toEqual({
        level: "repository",
        orgId: "org-a",
        repoId: "repo-a",
      });
      expect(
        P0_MINI_CASES.some((item) =>
          item.expected.relevant.some((entry) => entry.docId === hardNegative),
        ),
      ).toBe(false);
    }
  });
});
