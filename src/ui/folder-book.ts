import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { Args } from "../types.js";
import { cleanInterruptedOutput } from "../utils/output-transaction.js";
import type { PipelineReport } from "../utils/run-report.js";
import type { BookChoices } from "./folder-types.js";
import type { JobStore } from "./jobs.js";
import { DEFAULT_MINUTES } from "./options.js";
import { optimizationArguments, startPipeline, type RunSettings } from "./process.js";
import type { UiKey } from "./translations.js";

/** Where the command line runs, and what can stop it. */
export interface RunContext extends RunSettings {
  store: JobStore;
  signal: AbortSignal;
}

/** The interface stopped the book itself, for the user or because it took too long. */
export class StoppedBook extends Error {
  readonly reason: UiKey;
  constructor(reason: UiKey) {
    super(
      reason === "timeout"
        ? "The processing time limit was exceeded."
        : "The book was stopped before its end."
    );
    this.reason = reason;
  }
}

/** The report of this run only: an earlier one can remain when a book was stopped. */
async function readReport(file: string, startedAt: string): Promise<PipelineReport | undefined> {
  try {
    const report = JSON.parse(await fs.readFile(file, "utf8")) as PipelineReport;
    return report.startedAt >= startedAt && Array.isArray(report.steps) ? report : undefined;
  } catch {
    return undefined;
  }
}

/** Runs the command line in a private directory, until it ends or the user stops it. */
export async function runCommand(
  { store, pipelinePath, onProcess, signal }: RunContext,
  options: { args: (directory: string) => readonly string[]; minutes?: number; runId?: string }
): Promise<{ code: number | null; reason?: UiKey; directory: string }> {
  const owned = await store.createDirectory("folder-");
  try {
    if (signal.aborted) return { code: null, reason: "cancelled", directory: owned.directory };
    const { ended, stop } = startPipeline({
      directory: owned.directory,
      runId: options.runId,
      pipelinePath,
      onProcess,
      timeoutMs: (options.minutes ?? DEFAULT_MINUTES) * 60_000,
      args: options.args(owned.directory),
    });
    const cancel = () => void stop("cancelled").catch(() => undefined);
    signal.addEventListener("abort", cancel, { once: true });
    const end = await ended.finally(() => signal.removeEventListener("abort", cancel));
    return { ...end, directory: owned.directory };
  } finally {
    await store.remove(owned);
  }
}

/** Optimizes a book of a folder in a process of its own; rejects when there is no valid result. */
export async function optimizeBook(
  context: RunContext,
  target: Args,
  /** Name of the book, for the files that the user keeps. */
  name: string,
  { preset, options }: BookChoices,
  extra: readonly string[],
  onReport: (report: PipelineReport) => void
): Promise<void> {
  const runId = randomUUID();
  const startedAt = new Date().toISOString();
  const keptDirectory = options.keepFiles ? context.store.keptDirectory(name) : undefined;
  const { code, reason, directory } = await runCommand(context, {
    runId,
    minutes: options.minutes,
    args: (own) => [
      ...["-i", target.input, "-o", target.output],
      ...["--report-json", target.reportJson!, "--report-html", target.reportHtml!],
      ...extra,
      ...optimizationArguments(
        own,
        { ...options, preset, keptDirectory },
        context.imageConcurrency
      ),
    ],
  });
  // A process that was killed could not clean its files.
  if (code !== 0) await cleanInterruptedOutput(target.output, runId);
  const report = await readReport(target.reportJson!, startedAt);
  if (report) onReport(report);
  if (code === 0 && report?.success) return;
  if (reason) throw new StoppedBook(reason);
  const message = report?.error ?? "The book could not be processed.";
  throw new Error(message.split(directory + path.sep).join(""));
}
