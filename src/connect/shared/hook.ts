import { type AppendEventInput, type AppendEventOptions } from "../../memory/local/events.js";
import type { EnqueueJobInput } from "../../memory/local/jobs.js";
import { canonicalEventKey } from "../../shared/event-key.js";
import type { ClientAdapter } from "../contract/types.js";

export interface HookRuntime {
  appendEventWithJob(
    event: AppendEventInput,
    job: EnqueueJobInput,
    options?: AppendEventOptions,
  ): {
    event: { status: string; event: { eventKey: string } };
    job: { id: string; created: boolean };
  };
  enqueueJob(job: EnqueueJobInput): { id: string; created: boolean };
  warn?(message: string): void;
}

export interface HookOutcome {
  handled: boolean;
  eventType?: string;
  jobType?: string;
  warning?: string;
  error?: string;
}

/** Retries only transient SQLite locks; SQLite itself waits via busy_timeout. */
export function withBusyRetry<T>(
  fn: () => T,
  maxAttempts: number,
): { ok: true; value: T } | { ok: false; error: string } {
  let last = "";
  for (let attempt = 0; attempt < Math.max(1, maxAttempts); attempt += 1) {
    try {
      return { ok: true, value: fn() };
    } catch (error) {
      last = error instanceof Error ? error.message : String(error);
      if (!/SQLITE_BUSY|database is locked/i.test(last)) return { ok: false, error: last };
    }
  }
  return { ok: false, error: last };
}

/**
 * Appends a normalized event and registers its ingest job. Shared by every
 * adapter so hook behavior stays identical across clients (CLNT-010).
 */
export function registerEventHook(
  adapter: ClientAdapter,
  raw: unknown,
  runtime: HookRuntime,
  options: { maxAttempts?: number; warning?: string; maxPayloadBytes?: number } = {},
): HookOutcome {
  const event = adapter.events.normalize(raw);
  if (!event) {
    const warning = options.warning ?? "unknown or unsupported event";
    runtime.warn?.(warning);
    return { handled: false, warning };
  }
  const eventKey = canonicalEventKey({
    client: event.source.client,
    ...(event.source.clientInstanceId ? { clientInstanceId: event.source.clientInstanceId } : {}),
    ...(event.sessionId ? { sessionId: event.sessionId } : {}),
    type: event.type,
    ...(event.externalId ? { externalId: event.externalId } : {}),
    occurredAt: event.occurredAt,
    contentHash: event.contentHash,
  });
  const job: EnqueueJobInput = {
    type: "learning.ingest",
    idempotencyKey: `ingest:${eventKey}`,
    payload: {
      eventKey,
      eventType: event.type,
      clientId: event.source.client,
    },
  };
  const appendOptions: AppendEventOptions =
    options.maxPayloadBytes !== undefined ? { maxPayloadBytes: options.maxPayloadBytes } : {};
  const result = withBusyRetry(
    () => runtime.appendEventWithJob(event, job, appendOptions),
    options.maxAttempts ?? 3,
  );
  return {
    handled: true,
    eventType: event.type,
    jobType: job.type,
    ...(result.ok ? {} : { error: result.error }),
  };
}
