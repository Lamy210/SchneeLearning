import { describe, expect, it } from "vitest";
import { GOLDEN_FIXTURES, type GoldenFixture } from "../../src/connect/conformance/fixtures.js";
import {
  createMockAdapter,
  runConformance,
  runConformanceSuite,
} from "../../src/connect/conformance/kit.js";

function withFixture(
  predicate: (fixture: GoldenFixture) => boolean,
  change: (fixture: GoldenFixture) => GoldenFixture,
): GoldenFixture[] {
  return GOLDEN_FIXTURES.map((fixture) => (predicate(fixture) ? change(fixture) : fixture));
}

describe("adapter conformance kit", () => {
  it("passes for the mock Claude Code and OpenCode adapters", async () => {
    const claude = await runConformance(createMockAdapter("claude-code"));
    const opencode = await runConformance(createMockAdapter("opencode"));
    expect(claude.ok).toBe(true);
    expect(opencode.ok).toBe(true);
    expect(claude.checks.map((check) => check.name)).toContain("no-credentials");
  });

  it("passes golden equivalence across clients", async () => {
    const suite = await runConformanceSuite([
      createMockAdapter("claude-code"),
      createMockAdapter("opencode"),
    ]);
    expect(suite.ok).toBe(true);
    expect(suite.equivalence.map((check) => check.name)).toEqual([
      "equivalence:tool-completed-edit",
      "equivalence:tool-failed-test",
    ]);
  });

  it("ignores unknown events", async () => {
    const report = await runConformance(createMockAdapter("claude-code"));
    expect(
      report.checks.find((check) => check.name === "normalize:claude-code unknown hook")?.ok,
    ).toBe(true);
  });

  it("fails equivalence when a client leaks its own payload shape", async () => {
    const fixtures = withFixture(
      (fixture) =>
        fixture.client === "opencode" && fixture.equivalenceKey === "tool-completed-edit",
      (fixture) => ({
        ...fixture,
        normalized: {
          type: "tool.completed",
          sessionId: "s1",
          payload: { tool: "edit", files: ["src/a.ts"], hook: "tool.execute.after" },
        },
      }),
    );
    const suite = await runConformanceSuite(
      [createMockAdapter("claude-code"), createMockAdapter("opencode", fixtures)],
      { fixtures },
    );
    expect(suite.ok).toBe(false);
    expect(
      suite.equivalence.find((check) => check.name === "equivalence:tool-completed-edit")?.ok,
    ).toBe(false);
  });

  it("detects credential-like fields that reach persisted data", async () => {
    const fixtures = withFixture(
      (fixture) =>
        fixture.client === "opencode" && fixture.equivalenceKey === "tool-completed-edit",
      (fixture) => ({
        ...fixture,
        normalized: {
          type: "tool.completed",
          sessionId: "s1",
          payload: { tool: "edit", files: ["src/a.ts"], apiKey: "sk-leaked" },
        },
      }),
    );
    const report = await runConformance(createMockAdapter("opencode", fixtures), { fixtures });
    expect(report.ok).toBe(false);
    const credentials = report.checks.find((check) => check.name === "no-credentials");
    expect(credentials?.ok).toBe(false);
    expect(credentials?.detail).toContain("apiKey");
  });
});
