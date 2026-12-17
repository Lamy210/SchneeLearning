import { describe, expect, it } from "vitest";
import { newId, ulid } from "../../src/shared/ids.js";

const source = { now: () => 1_700_000_000_000, random: () => 0.5 };

describe("ulid", () => {
  it("is deterministic for a fixed source", () => {
    expect(ulid(source)).toBe(ulid(source));
  });

  it("has 26 Crockford base32 characters", () => {
    const value = ulid(source);
    expect(value).toHaveLength(26);
    expect(value).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
  });

  it("prefixes typed ids", () => {
    expect(newId("kn", source)).toMatch(/^kn_[0-9A-HJKMNP-TV-Z]{26}$/);
  });

  it("sorts by time for the same randomness", () => {
    const early = ulid({ now: () => 1, random: () => 0.5 });
    const late = ulid({ now: () => 2, random: () => 0.5 });
    expect(early < late).toBe(true);
  });
});
