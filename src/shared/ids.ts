const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

export interface IdSource {
  now: () => number;
  random: () => number;
}

const defaultSource: IdSource = {
  now: () => Date.now(),
  random: () => Math.random(),
};

/** Crockford Base32 ULID (26 chars): 48-bit time + 80-bit randomness. */
export function ulid(source: IdSource = defaultSource): string {
  let time = "";
  let t = Math.floor(source.now());
  for (let i = 0; i < 10; i++) {
    time = CROCKFORD.charAt(t % 32) + time;
    t = Math.floor(t / 32);
  }
  let random = "";
  for (let i = 0; i < 16; i++) {
    random += CROCKFORD.charAt(Math.floor(source.random() * 32));
  }
  return time + random;
}

export function newId(prefix: string, source?: IdSource): string {
  return `${prefix}_${ulid(source)}`;
}
