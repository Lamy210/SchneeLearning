import { createHash } from "node:crypto";
import { analyze, normalizeForMatching } from "./text.js";

export const FEATURE_DIMS = 2048;

function bucketAndSign(feature: string): { bucket: number; sign: number } {
  const digest = createHash("sha256").update(feature).digest();
  return {
    bucket: digest.readUInt32LE(0) % FEATURE_DIMS,
    sign: (digest[4] ?? 0) & 1 ? -1 : 1,
  };
}

/** Signed word + char 2-3 gram features. Lexical, not semantic. */
export function textFeatures(text: string): Float64Array {
  const vector = new Float64Array(FEATURE_DIMS);
  const add = (feature: string, weight: number) => {
    const { bucket, sign } = bucketAndSign(feature);
    vector[bucket] = (vector[bucket] ?? 0) + sign * weight;
  };
  for (const word of analyze(normalizeForMatching(text))) {
    add(`word:${word}`, 2);
    const chars = [...word];
    for (const size of [2, 3]) {
      for (let i = 0; i + size <= chars.length; i++) {
        add(`char${size}:${chars.slice(i, i + size).join("")}`, 1);
      }
    }
  }
  return vector;
}

export function idfWeights(rows: readonly Float64Array[]): Float64Array {
  const df = new Uint32Array(FEATURE_DIMS);
  for (const row of rows) {
    for (let i = 0; i < FEATURE_DIMS; i++) {
      if ((row[i] ?? 0) !== 0) df[i] = (df[i] ?? 0) + 1;
    }
  }
  const weights = new Float64Array(FEATURE_DIMS);
  for (let i = 0; i < FEATURE_DIMS; i++) {
    weights[i] = Math.log((rows.length + 1) / ((df[i] ?? 0) + 1)) + 1;
  }
  return weights;
}

export function weightedNormalized(features: Float64Array, idf: ArrayLike<number>): Float32Array {
  const out = new Float32Array(FEATURE_DIMS);
  let norm = 0;
  for (let i = 0; i < FEATURE_DIMS; i++) {
    const value = features[i] ?? 0;
    const weighted = Math.sign(value) * Math.log1p(Math.abs(value)) * (idf[i] ?? 1);
    out[i] = weighted;
    norm += weighted * weighted;
  }
  const magnitude = Math.sqrt(norm);
  if (magnitude > 0) {
    for (let i = 0; i < FEATURE_DIMS; i++) out[i] = (out[i] ?? 0) / magnitude;
  }
  return out;
}

export function cosine(left: Float32Array, right: Float32Array): number {
  let sum = 0;
  const length = Math.min(left.length, right.length);
  for (let i = 0; i < length; i++) sum += (left[i] ?? 0) * (right[i] ?? 0);
  return sum;
}

// Little-endian host assumption (documented); values are copied so later
// mutations of the source array cannot change an already-written BLOB.
export function toBlob(vector: Float32Array): Uint8Array {
  return new Uint8Array(
    vector.buffer.slice(vector.byteOffset, vector.byteOffset + vector.byteLength),
  );
}

/**
 * Reads a stored feature vector. When the BLOB is 4-byte aligned this is a
 * read-only view over its bytes (no copy): callers must not mutate it and
 * should not retain it longer than needed. Unaligned input is copied.
 */
export function fromBlob(blob: Uint8Array): Float32Array {
  if (blob.byteLength % 4 !== 0) throw new Error("invalid float32 blob length");
  if (blob.byteOffset % 4 === 0) {
    return new Float32Array(blob.buffer, blob.byteOffset, blob.byteLength / 4);
  }
  // Buffer#slice stays a view at the same unaligned offset, so copy explicitly.
  const copy = new Uint8Array(blob);
  return new Float32Array(copy.buffer, copy.byteOffset, copy.byteLength / 4);
}

export function float64ToBlob(vector: Float64Array): Uint8Array {
  return new Uint8Array(
    vector.buffer.slice(vector.byteOffset, vector.byteOffset + vector.byteLength),
  );
}

export function float64FromBlob(blob: Uint8Array): Float64Array {
  if (blob.byteLength % 8 !== 0) throw new Error("invalid float64 blob length");
  const copy = new Uint8Array(blob.byteLength);
  copy.set(blob);
  return new Float64Array(copy.buffer);
}
