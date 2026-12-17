import { describe, expect, it } from "vitest";
import {
  cosine,
  idfWeights,
  textFeatures,
  weightedNormalized,
} from "../../src/retrieval/feature-hash.js";

describe("feature hashing", () => {
  it("is deterministic", () => {
    expect([...textFeatures("cache key")]).toEqual([...textFeatures("cache key")]);
  });

  it("is more similar for related text", () => {
    const idf = idfWeights([textFeatures("cache key update"), textFeatures("unrelated topic")]);
    const query = weightedNormalized(textFeatures("cache key"), idf);
    const related = weightedNormalized(textFeatures("cache key update"), idf);
    const unrelated = weightedNormalized(textFeatures("unrelated topic"), idf);
    expect(cosine(query, related)).toBeGreaterThan(cosine(query, unrelated));
  });

  it("handles Japanese characters", () => {
    const idf = idfWeights([textFeatures("キャッシュキー"), textFeatures("別の話題")]);
    const query = weightedNormalized(textFeatures("キャッシュ"), idf);
    const related = weightedNormalized(textFeatures("キャッシュキー"), idf);
    const unrelated = weightedNormalized(textFeatures("別の話題"), idf);
    expect(cosine(query, related)).toBeGreaterThan(cosine(query, unrelated));
  });

  it("is empty for empty text", () => {
    const idf = idfWeights([]);
    const vector = weightedNormalized(textFeatures(""), idf);
    expect(vector.every((value) => value === 0)).toBe(true);
  });
});
