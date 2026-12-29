import { setTimeout } from "node:timers/promises";
import { pathToFileURL } from "node:url";
// @ts-expect-error Native Node TypeScript requires the source extension.
import { api, summary } from "./release-pr.ts";

/**
 * The gate of the CI workflow. Every check must succeed, with one exception:
 * GitHub sometimes has no free Mac and gives up after 15 minutes, before the
 * macOS job starts. That says nothing about the code, so it does not block a
 * merge. A macOS job that started must succeed, and a release always needs it:
 * its workflow builds and tests the published application itself.
 */

export interface Job {
  id: number;
  name: string;
  conclusion: string | null;
  runner_id: number | null;
}

export interface Services {
  jobs: () => Job[];
  annotations: (job: number) => Array<{ message: string | null }>;
  pause: () => Promise<void>;
}

const ATTEMPTS = 4;

/** GitHub states that no Mac ever took the macOS job. A job cancelled by someone does not count. */
export async function noMacWasFree({ jobs, annotations, pause }: Services): Promise<boolean> {
  // The explanation can appear shortly after the end of the job.
  for (let attempt = 1; ; attempt++) {
    const found = jobs().filter(({ name }) => name.startsWith("desktop / "));
    const [job] = found;
    if (!job || found.length > 1 || job.runner_id) return false;
    if (
      job.conclusion === "cancelled" &&
      annotations(job.id).some(({ message }) => message?.includes("not acquired by Runner"))
    )
      return true;
    if (attempt === ATTEMPTS) return false;
    await pause();
  }
}

/** Tells whether the macOS application was tested; throws when a check blocks the merge. */
export async function requireChecks(
  needs: Record<string, { result: string }>,
  services: Services
): Promise<{ macTested: boolean }> {
  const names = ["audit", "quality", "docker", "desktop"];
  const failed = names.filter((name) => needs[name]?.result !== "success");
  if (!failed.length) return { macTested: true };
  if (failed.join() === "desktop" && (await noMacWasFree(services))) return { macTested: false };
  const results = names.map((name) => `${name}=${needs[name]?.result ?? "missing"}`);
  throw new Error(`Required checks failed or were skipped: ${results.join(" ")}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const repo = process.env.GITHUB_REPOSITORY!;
  const { macTested } = await requireChecks(JSON.parse(process.env.NEEDS!), {
    jobs: () =>
      api<{ jobs: Job[] }>(
        repo,
        "GET",
        `actions/runs/${process.env.GITHUB_RUN_ID}/jobs?filter=latest&per_page=100`
      ).jobs,
    annotations: (job) => api(repo, "GET", `check-runs/${job}/annotations`),
    pause: () => setTimeout(10_000),
  });
  if (macTested) summary("Every required check passed.");
  else {
    const report =
      "GitHub had no free Mac, so the macOS application was not tested here. The other checks passed. Run pnpm test:desktop on a Mac before merging.";
    summary(report);
    console.log(`::warning::${report}`);
  }
}
