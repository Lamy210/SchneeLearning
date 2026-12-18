import { describe, expect, it } from "vitest";
import {
  analyzeOutcome,
  EPISODE_GROUPING_VERSION,
  type EpisodeEvent,
  groupEpisodes,
} from "../../src/learning/episode.js";

const at = (minute: number): string =>
  new Date(Date.parse("2026-12-18T00:00:00.000Z") + minute * 60_000).toISOString();

const event = (overrides: Partial<EpisodeEvent> & { id: string }): EpisodeEvent => ({
  sessionId: "s1",
  type: "tool",
  occurredAt: at(0),
  ...overrides,
});

describe("episode grouping", () => {
  it("keeps fail, edit and pass in one episode", () => {
    const episodes = groupEpisodes([
      event({ id: "e1", type: "test.result", occurredAt: at(0), files: ["src/a.ts"] }),
      event({ id: "e2", type: "file.edited", occurredAt: at(3), files: ["src/a.ts"] }),
      event({ id: "e3", type: "test.result", occurredAt: at(6), files: ["src/a.ts"] }),
    ]);
    expect(episodes).toHaveLength(1);
    expect(episodes[0]?.eventIds).toEqual(["e1", "e2", "e3"]);
    expect(episodes[0]?.groupingVersion).toBe(EPISODE_GROUPING_VERSION);
  });

  it("separates unrelated sessions", () => {
    const episodes = groupEpisodes([
      event({ id: "e1", sessionId: "s1", occurredAt: at(0) }),
      event({ id: "e2", sessionId: "s2", occurredAt: at(1) }),
    ]);
    expect(episodes).toHaveLength(2);
  });

  it("joins sessions that share a task within the window", () => {
    const episodes = groupEpisodes([
      event({ id: "e1", sessionId: "s1", taskKey: "t1", occurredAt: at(0) }),
      event({ id: "e2", sessionId: "s2", taskKey: "t1", occurredAt: at(5) }),
    ]);
    expect(episodes).toHaveLength(1);
    expect(episodes[0]?.sessionIds).toEqual(["s1", "s2"]);
  });

  it("attaches a late event within the grace window and records the decision", () => {
    const episodes = groupEpisodes(
      [
        event({ id: "e1", occurredAt: at(0), files: ["a.ts"] }),
        event({ id: "e2", occurredAt: at(31), files: ["a.ts"] }),
      ],
      { windowMs: 10 * 60_000, lateGraceMs: 30 * 60_000 },
    );
    expect(episodes).toHaveLength(1);
    expect(episodes[0]?.lateDecisions).toEqual([
      expect.objectContaining({ eventId: "e2", decision: "attached" }),
    ]);
  });

  it("starts a linked episode for a very late event", () => {
    const episodes = groupEpisodes(
      [
        event({ id: "e1", occurredAt: at(0), files: ["a.ts"] }),
        event({ id: "e2", occurredAt: at(120), files: ["a.ts"] }),
      ],
      { windowMs: 10 * 60_000, lateGraceMs: 5 * 60_000 },
    );
    expect(episodes).toHaveLength(2);
    const linked = episodes[1];
    expect(linked?.lateDecisions[0]).toEqual(
      expect.objectContaining({
        eventId: "e2",
        decision: "linked-new",
        linkedEpisodeKey: episodes[0]?.episodeKey,
      }),
    );
  });

  it("follows causal chains beyond the window", () => {
    const episodes = groupEpisodes([
      event({ id: "e1", occurredAt: at(0), sessionId: "s1" }),
      event({ id: "e2", occurredAt: at(180), sessionId: "s2", causalParentId: "e1" }),
    ]);
    expect(episodes).toHaveLength(1);
    expect(episodes[0]?.eventIds).toEqual(["e1", "e2"]);
  });

  it("is order independent and keeps the key stable when a late event attaches", () => {
    const base = [
      event({ id: "e1", occurredAt: at(0), files: ["a.ts"] }),
      event({ id: "e2", occurredAt: at(5), files: ["a.ts"] }),
    ];
    const first = groupEpisodes(base);
    const shuffled = groupEpisodes([...base].reverse());
    expect(shuffled).toEqual(first);
    const withLate = groupEpisodes([
      ...base,
      event({ id: "e3", occurredAt: at(20), files: ["a.ts"] }),
    ]);
    expect(withLate[0]?.episodeKey).toBe(first[0]?.episodeKey);
  });

  it("marks episodes closed relative to now", () => {
    const episodes = groupEpisodes([event({ id: "e1", occurredAt: at(0) })], {
      windowMs: 10 * 60_000,
      now: at(60),
    });
    expect(episodes[0]?.closed).toBe(true);
  });
});

describe("work outcome", () => {
  it("records a change with passing tests as improved but still limited", () => {
    const outcome = analyzeOutcome({
      diff: { changedFiles: ["src/a.ts"] },
      tests: [{ status: "passed" }],
      build: "passed",
    });
    expect(outcome.kind).toBe("improved");
    expect(outcome.limitedEvidence).toBe(true);
    expect(outcome.coveredByTests).toBe(true);
  });

  it("treats failures and requested changes as regressed", () => {
    expect(
      analyzeOutcome({ tests: [{ status: "failed" }], review: "changes_requested" }).kind,
    ).toBe("regressed");
  });

  it("is unchanged when tests pass without a diff", () => {
    expect(analyzeOutcome({ tests: [{ status: "passed" }] }).kind).toBe("unchanged");
  });

  it("is unknown when nothing covers the change", () => {
    const outcome = analyzeOutcome({ diff: { changedFiles: ["src/a.ts"] } });
    expect(outcome.kind).toBe("unknown");
    expect(outcome.coveredByTests).toBe(false);
  });

  it("is unknown for skipped or unknown tests", () => {
    expect(analyzeOutcome({ tests: [{ status: "skipped" }] }).kind).toBe("unknown");
    expect(analyzeOutcome({ tests: [{ status: "unknown" }] }).kind).toBe("unknown");
  });
});
