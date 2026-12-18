import { runWorkerOnce } from "../../worker/runner.js";

export interface WorkerCommandOptions {
  cwd: string;
  once?: boolean;
  maxJobs?: number;
}

export async function runWorker(options: WorkerCommandOptions): Promise<void> {
  const max = options.once === true ? 1 : (options.maxJobs ?? Number.POSITIVE_INFINITY);
  let done = 0;
  while (done < max) {
    const result = runWorkerOnce({ cwd: options.cwd });
    if (!result.processed) break;
    console.log(
      `processed ${result.jobType ?? "job"} ${result.jobId ?? ""} ${result.detail ?? ""}`.trim(),
    );
    done += 1;
    if (options.once === true) break;
  }
  if (done === 0) {
    console.log("no pending jobs");
  }
}
