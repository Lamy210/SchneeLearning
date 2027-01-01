import { randomBytes } from "node:crypto";

const CROCKFORD_BASE32 = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** Generates a Crockford base32 encoded ULID-like identifier (26 chars). */
export function generateUlid(): string {
  const bytes = randomBytes(16);
  // Encode 128 bits into 26 base32 characters (5 bits each, last char uses 3 bits)
  let result = "";
  for (let i = 0; i < 26; i++) {
    const bitOffset = i * 5;
    const byteIndex = Math.floor(bitOffset / 8);
    const bitIndex = bitOffset % 8;
    // Extract 5 bits spanning up to 2 bytes
    const value = (((bytes[byteIndex] ?? 0) << 8) | (bytes[byteIndex + 1] ?? 0)) >> (11 - bitIndex);
    result += CROCKFORD_BASE32[value & 0x1f];
  }
  return result;
}
