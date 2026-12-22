import { runWorkerOnce } from "../../worker/runner.js";

export interface WorkerCommandOptions {
  cwd: string;
  once?: boolean;
  maxJobs?: number;
  /** Keep polling when the queue is empty until the signal aborts. */
  watch?: boolean;
  /** Delay between empty polls in watch mode. */
  idleMs?: number;
  /** Stops the loop between jobs; an aborted signal exits after the current job. */
  signal?: AbortSignal;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
  });
}

export async function runWorker(options: WorkerCommandOptions): Promise<void> {
  const max = options.once === true ? 1 : (options.maxJobs ?? Number.POSITIVE_INFINITY);
  const idleMs = options.idleMs ?? 1000;
  let done = 0;
  while (done < max && !options.signal?.aborted) {
    const result = runWorkerOnce({ cwd: options.cwd });
    if (!result.processed) {
      if (options.watch !== true || options.once === true) break;
      await sleep(idleMs, options.signal);
      continue;
    }
    console.log(
      `processed ${result.jobType ?? "job"} ${result.jobId ?? ""} ${result.detail ?? ""}`.trim(),
    );
    done += 1;
    if (options.once === true) break;
    // A macrotask yield lets SIGINT/SIGTERM handlers run between jobs.
    await sleep(0);
  }
  if (options.signal?.aborted) {
    console.log(`worker stopped after ${done} job(s)`);
  } else if (done === 0) {
    console.log("no pending jobs");
  }
}
