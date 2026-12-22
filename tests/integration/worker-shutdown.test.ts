import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runInit } from "../../src/cli/commands/init.js";
import { runWorker } from "../../src/cli/commands/worker.js";

let dir: string | undefined;

afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

describe("worker loop shutdown", () => {
  it("keeps watching an empty queue until aborted", async () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-worker-"));
    runInit({ cwd: dir });
    const controller = new AbortController();
    const loop = runWorker({
      cwd: dir,
      watch: true,
      idleMs: 10,
      signal: controller.signal,
    });
    setTimeout(() => controller.abort(), 30);
    await loop;
  });

  it("exits immediately when the signal is already aborted", async () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-worker-"));
    runInit({ cwd: dir });
    const controller = new AbortController();
    controller.abort();
    await runWorker({ cwd: dir, watch: true, idleMs: 1, signal: controller.signal });
  });

  it("drains the queue and exits without watch", async () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-worker-"));
    runInit({ cwd: dir });
    await runWorker({ cwd: dir });
  });
});
