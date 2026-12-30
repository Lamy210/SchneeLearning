import { DatabaseSync } from "node:sqlite";
import { describe } from "vitest";
import { NodeSqliteDriver } from "../../src/memory/local/node-driver.js";
import { runDriverConformance } from "./sqlite-driver-conformance.js";

describe("NodeSqliteDriver", () => {
  runDriverConformance(() => {
    const db = new DatabaseSync(":memory:");
    return new NodeSqliteDriver(db);
  });
});
