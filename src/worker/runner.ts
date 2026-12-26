import { existsSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { type LearningIngestPayload, processLearningIngestJob } from "../learning/ingest.js";
import { migrate, openDatabase } from "../memory/local/db.js";
import {
  completeJob,
  failJob,
  type LeasedJob,
  leaseJob,
  recoverExpiredJobs,
} from "../memory/local/jobs.js";
import { SearchEngine } from "../retrieval/engine.js";
import { loadTermDictionaryFromCwd } from "../retrieval/terms.js";
import { loadConfig, type SchneeConfig } from "../shared/config.js";

export interface WorkerProcessResult {
  processed: boolean;
  jobId?: string;
  jobType?: string;
  detail?: string;
}

function parseIngestPayload(job: LeasedJob): LearningIngestPayload {
  const payload = job.payload;
  if (payload !== null && typeof payload === "object" && !Array.isArray(payload)) {
    const record = payload as Record<string, unknown>;
    if (typeof record.eventKey === "string") {
      const clientId =
        typeof record.clientId === "string" &&
        record.clientId.length > 0 &&
        record.clientId.length <= 128
          ? record.clientId
          : undefined;
      return {
        eventKey: record.eventKey,
        ...(typeof record.eventType === "string" ? { eventType: record.eventType } : {}),
        ...(clientId !== undefined ? { clientId } : {}),
      };
    }
  }
  throw new Error("learning.ingest payload missing eventKey");
}

function dispatchJob(
  db: DatabaseSync,
  engine: SearchEngine,
  config: SchneeConfig,
  cwd: string,
  job: LeasedJob,
): string {
  switch (job.type) {
    case "learning.ingest": {
      const result = processLearningIngestJob(db, engine, config, cwd, parseIngestPayload(job));
      return `episode=${result.episodeKey} candidates=${result.candidates} persisted=${result.persisted}`;
    }
    case "session.checkpoint":
      return "checkpoint acknowledged (snapshot persistence is P0-10)";
    default:
      throw new Error(`unsupported job type: ${job.type}`);
  }
}

export interface RunWorkerOnceOptions {
  cwd: string;
  owner?: string;
}

/** Leases and runs at most one pending job, then returns. */
export function runWorkerOnce(options: RunWorkerOnceOptions): WorkerProcessResult {
  const config = loadConfig(options.cwd);
  const databasePath = join(options.cwd, ".schnee", "local", "schnee.db");
  if (!existsSync(databasePath)) {
    throw new Error(`database not found: ${databasePath} (run schnee init)`);
  }
  const db = openDatabase(databasePath);
  try {
    migrate(db);
    recoverExpiredJobs(db);
    const engine = new SearchEngine(
      db,
      config.retrieval.weights,
      60,
      undefined,
      config.retrieval.bm25ColumnWeights,
      loadTermDictionaryFromCwd(options.cwd),
    );
    const owner = options.owner ?? `worker-${process.pid}`;
    const job = leaseJob(db, owner);
    if (!job) return { processed: false };

    try {
      const detail = dispatchJob(db, engine, config, options.cwd, job);
      const ok = completeJob(db, job);
      if (!ok) return { processed: false, detail: "stale fence token on complete" };
      return { processed: true, jobId: job.id, jobType: job.type, detail };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      failJob(db, job, message);
      throw error;
    }
  } finally {
    db.close();
  }
}
