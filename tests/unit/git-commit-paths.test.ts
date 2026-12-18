import { describe, expect, it } from "vitest";
import { assertRepoRelativeSchneePath } from "../../src/memory/git/commit.js";

describe("assertRepoRelativeSchneePath", () => {
  it("accepts tracked roots", () => {
    expect(assertRepoRelativeSchneePath(".schnee/knowledge/lesson/x.json")).toBe(
      ".schnee/knowledge/lesson/x.json",
    );
    expect(assertRepoRelativeSchneePath(".schnee/governance/org/approvals/ap_x.json")).toBe(
      ".schnee/governance/org/approvals/ap_x.json",
    );
  });

  it("rejects outside .schnee and local-only trees", () => {
    expect(() => assertRepoRelativeSchneePath("src/foo.ts")).toThrow(/\.schnee/);
    expect(() => assertRepoRelativeSchneePath(".schnee/local/schnee.db")).toThrow(/tracked/);
  });
});
