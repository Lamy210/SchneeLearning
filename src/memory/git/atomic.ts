import { randomBytes } from "node:crypto";
import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";
import { scrubSecrets } from "../../connect/shared/scrub.js";

export function assertPersistableJson(value: unknown): void {
  const raw = JSON.stringify(value);
  if (scrubSecrets(raw) !== raw) {
    throw new Error("D3: secret-like content must not be written to Git memory");
  }
}

/** Writes JSON atomically with mode 0600 and rejects secret-like payloads. */
export function atomicWriteJson(path: string, value: unknown): void {
  assertPersistableJson(value);
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  const body = `${JSON.stringify(value, null, 2)}\n`;
  writeFileSync(tmp, body, { mode: 0o600 });
  const fd = openSync(tmp, "r+");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, path);
  const dirFd = openSync(dir, "r");
  try {
    fsyncSync(dirFd);
  } finally {
    closeSync(dirFd);
  }
}

export function tryUnlink(path: string): void {
  try {
    unlinkSync(path);
  } catch {
    // ignore missing temp files in tests
  }
}
