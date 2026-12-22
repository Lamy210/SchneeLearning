import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { integrityCheck, migrate, openDatabase } from "../../src/memory/local/db.js";
import { countEvents } from "../../src/memory/local/events.js";

let dir: string | undefined;

afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

const dbModule = fileURLToPath(new URL("../../src/memory/local/db.ts", import.meta.url));
const eventsModule = fileURLToPath(new URL("../../src/memory/local/events.ts", import.meta.url));

const SESSIONS = 10;
const EVENTS_PER_SESSION = 5;

const childScript = `
import { openDatabase } from ${JSON.stringify(dbModule)};
import { appendEvent } from ${JSON.stringify(eventsModule)};

const [, , databasePath, session] = process.argv;
const db = openDatabase(databasePath);
try {
  for (let index = 0; index < ${EVENTS_PER_SESSION}; index += 1) {
    appendEvent(db, {
      type: "prompt.submitted",
      source: { client: "claude-code" },
      sessionId: session,
      scopeKey: "org-a__repo-a",
      trust: "T1",
      occurredAt: new Date().toISOString(),
      externalId: session + "-" + index,
      contentHash: (session + "-" + index).padEnd(64, "a").slice(0, 64),
      payload: { text: "hello " + index },
      redaction: { applied: false, detectors: [], fields: [], classification: "D1" },
    });
  }
} finally {
  db.close();
}
`;

function runChild(scriptPath: string, databasePath: string, session: string): Promise<void> {
  return new Promise((resolve, reject) => {
    // The sources use NodeNext .js specifiers over .ts files, which Node cannot
    // resolve; the project's runtime for sources is Bun.
    const child = spawn("bun", [scriptPath, databasePath, session], {
      stdio: ["ignore", "ignore", "pipe"],
    });
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on("error", reject);
    child.on("exit", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`session ${session} exited with ${code}: ${stderr}`));
    });
  });
}

describe("parallel sessions (DATA-015)", () => {
  it("loses no committed writes when ten sessions write at once", async () => {
    dir = mkdtempSync(join(tmpdir(), "schnee-parallel-"));
    const databasePath = join(dir, "schnee.db");
    const setup = openDatabase(databasePath);
    try {
      migrate(setup);
    } finally {
      setup.close();
    }
    const scriptPath = join(dir, "session.ts");
    writeFileSync(scriptPath, childScript);

    await Promise.all(
      Array.from({ length: SESSIONS }, (_, index) =>
        runChild(scriptPath, databasePath, `ses-${index}`),
      ),
    );

    const db = openDatabase(databasePath);
    try {
      expect(countEvents(db)).toBe(SESSIONS * EVENTS_PER_SESSION);
      const distinct = db.prepare("SELECT COUNT(DISTINCT event_key) AS n FROM events").get() as {
        n: number;
      };
      expect(distinct.n).toBe(SESSIONS * EVENTS_PER_SESSION);
      expect(integrityCheck(db)).toBe("ok");
    } finally {
      db.close();
    }
  });
});
