import { describe, expect, it } from "vitest";
import {
  cosine,
  fromBlob,
  idfWeights,
  textFeatures,
  toBlob,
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

  it("round-trips blobs through aligned and unaligned views", () => {
    const vector = new Float32Array([0.5, -1.25, 3]);
    const blob = toBlob(vector);
    expect([...fromBlob(blob)]).toEqual([...vector]);

    const padded = new Uint8Array(blob.byteLength + 3);
    padded.set(blob, 3);
    const unaligned = padded.subarray(3);
    expect(unaligned.byteOffset % 4).not.toBe(0);
    expect([...fromBlob(unaligned)]).toEqual([...vector]);

    // Aligned but not at offset 0: the aligned branch must honour byteOffset.
    const alignedPadded = new Uint8Array(blob.byteLength + 4);
    alignedPadded.set(blob, 4);
    const alignedOffset = alignedPadded.subarray(4);
    expect(alignedOffset.byteOffset % 4).toBe(0);
    expect([...fromBlob(alignedOffset)]).toEqual([...vector]);

    // Buffer#slice returns a view at the same unaligned offset, so the
    // fallback must copy instead of slicing.
    const buffer = Buffer.concat([Buffer.alloc(3), Buffer.from(blob)]);
    const bufferView = buffer.subarray(3);
    expect(bufferView.byteOffset % 4).not.toBe(0);
    expect([...fromBlob(bufferView)]).toEqual([...vector]);
  });
});
