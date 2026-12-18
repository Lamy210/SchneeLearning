import { describe, expect, it } from "vitest";
import { knowledgeIdFromCandidate } from "../../src/memory/git/persist.js";

describe("knowledgeIdFromCandidate", () => {
  it("formats kn_ id with 26 crockford chars", () => {
    const id = knowledgeIdFromCandidate("lc_lesson_ev_test");
    expect(id).toMatch(/^kn_[0-9A-HJKMNP-TV-Z]{26}$/);
  });
});
