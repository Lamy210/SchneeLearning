import { describe, expect, it } from "vitest";
import { validateSuite } from "../../src/eval/dataset.js";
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
      expect(result.aggregate.caseCount).toBe(8);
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
      for (const forbidden of ["kn_other_scope", "kn_revoked", "kn_old_api", "kn_expired"]) {
        expect(retrieved.has(forbidden)).toBe(false);
      }
    } finally {
      db.close();
    }
  });

  it("reports no-answer accuracy, false positives and false negatives", () => {
    const { db, result } = bench();
    try {
      // One no-answer case, answered correctly: no false positive.
      expect(result.aggregate.noAnswer.cases).toBe(1);
      expect(result.aggregate.noAnswer.falsePositives).toBe(0);
      expect(result.aggregate.noAnswer.falsePositiveRate).toBe(0);
      expect(result.aggregate.noAnswer.specificity).toBe(1);
      // Every false negative is an answerable case the engine left unanswered.
      const missed = result.runs.filter((run) => run.expected.relevant.length > 0 && run.noAnswer);
      expect(result.aggregate.noAnswer.falseNegatives).toBe(missed.length);
      expect(result.aggregate.mean.noAnswerAccuracy).toBe(
        (result.runs.length - missed.length) / result.runs.length,
      );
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
});
