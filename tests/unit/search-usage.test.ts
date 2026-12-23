import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { migrate } from "../../src/memory/local/db.js";
import { countEvents } from "../../src/memory/local/events.js";
import { SearchEngine } from "../../src/retrieval/engine.js";
import {
  recordSearchUsage,
  SEARCH_USAGE_EVENT_TYPE,
  searchUsageSample,
} from "../../src/retrieval/usage.js";
import { sha256 } from "../../src/shared/hash.js";

const SCOPE = "org-a__repo-a";
const NOW = "2026-12-24T00:00:00.000Z";

describe("search usage log", () => {
  it("records metadata only and stays idempotent per sample", () => {
    const db = new DatabaseSync(":memory:");
    try {
      migrate(db);
      const engine = new SearchEngine(db);
      engine.upsertDocument({
        id: "d1",
        kind: "lesson",
        scopeKey: SCOPE,
        title: "cache invalidation",
        text: "cache invalidation range",
      });
      const response = engine.search("秘密のクエリ cache", { scopeKey: SCOPE, limit: 5 });
      const sample = searchUsageSample(response, { scopeKey: SCOPE, at: NOW });
      expect(sample.queryHash).toBe(sha256("秘密のクエリ cache"));
      expect(sample.hits).toBe(response.hits.length);
      expect(sample.noAnswer).toBe(response.noAnswer);

      expect(recordSearchUsage(db, sample, { client: "mcp" }).status).toBe("inserted");
      const row = db.prepare("SELECT type, payload FROM events").get() as {
        type: string;
        payload: string;
      };
      expect(row.type).toBe(SEARCH_USAGE_EVENT_TYPE);
      // The query text is never persisted.
      expect(row.payload).not.toContain("秘密のクエリ");
      expect(JSON.parse(row.payload).queryHash).toBe(sample.queryHash);

      expect(recordSearchUsage(db, sample, { client: "mcp" }).status).toBe("duplicate");
      expect(countEvents(db)).toBe(1);
    } finally {
      db.close();
    }
  });
});
