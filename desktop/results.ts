import type { JobView } from "../src/ui/job-view.js";

/** Follows which optimized books were saved, to ask before closing the window loses one. */
export class SavedResults {
  private readonly saved = new Set<string>();

  /** Remembers a finished download from its address, given the books that exist. */
  remember(address: string, jobs: readonly JobView[]): void {
    const { pathname } = new URL(address);
    const id = /^\/api\/jobs\/([a-f0-9-]{36})\/download$/.exec(pathname)?.[1];
    const all = pathname === "/api/jobs/download";
    for (const job of jobs)
      if (isOptimized(job) && (all || job.id === id)) this.saved.add(resultOf(job));
  }

  wouldLose(jobs: readonly JobView[]): boolean {
    return jobs.some(
      (job) =>
        ["uploading", "running", "cancelling"].includes(job.state) ||
        (isOptimized(job) && !this.saved.has(resultOf(job)))
    );
  }
}

/** Analyses and EPUBCheck checks have nothing to save: they are quick to run again. */
const isOptimized = (job: JobView): boolean =>
  job.state === "success" && (job.mode ?? "optimize") === "optimize";

/** A book tried again with WebP keeps its id, but has a lighter result that was not saved yet. */
const resultOf = (job: JobView): string => `${job.id} ${job.summary?.outputBytes}`;
