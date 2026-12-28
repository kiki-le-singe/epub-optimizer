import type { Dirent } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { planBatch, runBatch, type BatchProgress } from "../batch.js";
import type { Args, Preset } from "../types.js";
import { cleanInterruptedOutput } from "../utils/output-transaction.js";
import type { PipelineReport } from "../utils/run-report.js";
import { HttpError } from "./http.js";
import { createOwned, type JobStore } from "./jobs.js";
import { DEFAULT_MINUTES, type UiOptions } from "./options.js";
import { optimizationArguments, startPipeline } from "./process.js";
import type { UiKey } from "./translations.js";

/** What only the desktop application can do. The page never chooses a path by itself. */
export interface FolderHost {
  /** Shows the folder dialog of the system; undefined when the user cancels it. */
  choose: (kind: "input" | "output", current: string | undefined) => Promise<string | undefined>;
  /** Shows a folder in the file manager. */
  reveal: (directory: string) => Promise<void>;
}

export interface FolderBook {
  name: string;
  bytes: number;
  /** A "skipped" book was not finished when the run stopped. */
  state: "waiting" | "running" | "success" | "failed" | "skipped";
  outputBytes?: number;
  /** Message of the command line, or a code when the interface itself stopped the book. */
  error?: string;
  errorCode?: UiKey;
}
/** What the page knows about the chosen folder. Paths are only shown, never read back. */
export interface FolderView {
  input: string;
  output: string;
  /** The output folder already holds results or reports with the same names. */
  replaces: boolean;
  state: "ready" | "running" | "cancelling" | "success" | "failed" | "cancelled";
  books: FolderBook[];
  /** Why the run stopped before the end; a book has its own error. */
  error?: string;
  errorCode?: UiKey;
}
interface Folder extends FolderView {
  /** Files that a run would write. */
  targets: string[];
  inputDirectory: string;
  outputDirectory: string;
}
export interface FolderChoices {
  preset: Preset;
  options: UiOptions;
  /** Books processed at the same time. */
  jobs: number;
  /** The user accepts to replace earlier results. */
  replace: boolean;
}

/** Summary written beside the results, with the JSON one. */
const REPORT = "batch-report.html";
const OUTPUT = "optimized";

const shown = (directory: string): string => {
  const home = os.homedir() + path.sep;
  return directory.startsWith(home) ? path.join("~", directory.slice(home.length)) : directory;
};
const batchArguments = (inputDirectory: string, outputDirectory: string) =>
  ({
    batch: inputDirectory,
    outputDir: outputDirectory,
    reportHtml: path.join(outputDirectory, REPORT),
  }) as Args;
const exists = (file: string): Promise<boolean> =>
  fs.lstat(file).then(
    () => true,
    () => false
  );
const someExist = async (files: readonly string[]): Promise<boolean> =>
  (await Promise.all(files.map(exists))).includes(true);

async function readFolder(inputDirectory: string, outputDirectory: string): Promise<Folder> {
  const entries = await fs.readdir(inputDirectory, { withFileTypes: true }).catch(() => undefined);
  if (!entries) throw new HttpError(400, "folderRefused");
  // Some applications keep a book as a folder whose name also ends with ".epub".
  const isBook = (entry: Dirent) =>
    !entry.isDirectory() && /\.epub$/i.test(entry.name) && !entry.name.startsWith("._");
  if (!entries.some(isBook)) throw new HttpError(400, "folderEmpty");
  // The same plan as the command line, which refuses unsafe files before anything is written.
  const plan = await planBatch(batchArguments(inputDirectory, outputDirectory)).catch(() => {
    throw new HttpError(400, "folderRefused");
  });
  const targets = [
    ...[plan.reportJson, plan.reportHtml!],
    ...plan.books.flatMap((book) => [book.output, book.reportJson, book.reportHtml!]),
  ];
  return {
    targets,
    inputDirectory,
    outputDirectory,
    input: shown(inputDirectory),
    output: shown(outputDirectory),
    replaces: await someExist(targets),
    state: "ready",
    books: await Promise.all(
      plan.books.map(async ({ input }) => ({
        name: path.basename(input),
        bytes: (await fs.stat(input)).size,
        state: "waiting" as const,
      }))
    ),
  };
}

/** External drives and e-readers often lack the hard links that "--no-overwrite" relies on. */
async function supportsLinks(directory: string): Promise<boolean> {
  const probe = path.join(directory, `.epub-optimizer-${randomUUID()}`);
  try {
    await fs.writeFile(probe, "", { flag: "wx" });
    await fs.link(probe, probe + "-link");
    return true;
  } catch {
    return false;
  } finally {
    for (const file of [probe + "-link", probe]) await fs.rm(file, { force: true });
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

/**
 * Optimizes a whole folder of this computer, for the desktop application. It is the batch of the
 * command line, with a process for each book: one can be stopped without losing the others.
 */
export class FolderRuns {
  private readonly host: FolderHost;
  private readonly store: JobStore;
  private readonly pipelinePath?: string;
  private readonly closed = new AbortController();
  private folder?: Folder;
  /** A dialog is open, or the folder is being checked before a run. */
  private preparing = false;
  private run?: { stop: AbortController; finished: Promise<void> };

  constructor(host: FolderHost, store: JobStore, pipelinePath?: string) {
    this.host = host;
    this.store = store;
    this.pipelinePath = pipelinePath;
  }

  view(): FolderView | null {
    if (!this.folder) return null;
    const { input, output, replaces, state, books, error, errorCode } = this.folder;
    return { input, output, replaces, state, books, error, errorCode };
  }

  /** Lets the user choose the folder of books, or where the results go. */
  async choose(kind: "input" | "output"): Promise<void> {
    const current = this.folder;
    if (kind === "output" && !current) throw new HttpError(404, "notFound");
    if (this.isBusy()) throw new HttpError(409, "busy");
    this.preparing = true;
    try {
      const chosen = await this.ask(
        kind,
        kind === "input" ? current?.inputDirectory : current?.outputDirectory
      );
      if (!chosen) return;
      // A link chosen by the user leads to a real folder; the command line refuses links.
      const directory = await fs.realpath(chosen).catch(() => {
        throw new HttpError(400, "folderRefused");
      });
      this.folder =
        kind === "input"
          ? await readFolder(directory, path.join(directory, OUTPUT))
          : await readFolder(current!.inputDirectory, directory);
    } finally {
      this.preparing = false;
    }
  }

  forget(): void {
    if (this.isBusy()) throw new HttpError(409, "busy");
    this.folder = undefined;
  }

  async reveal(): Promise<void> {
    if (!this.folder || !(await exists(this.folder.outputDirectory)))
      throw new HttpError(404, "notFound");
    await this.host.reveal(this.folder.outputDirectory);
  }

  async start(choices: FolderChoices): Promise<void> {
    if (!this.folder) throw new HttpError(404, "notFound");
    if (this.preparing) throw new HttpError(409, "busy");
    this.store.reserve();
    this.preparing = true;
    try {
      // Books and results may have changed since the folder was chosen.
      const folder = await readFolder(this.folder.inputDirectory, this.folder.outputDirectory);
      this.folder = folder;
      if (folder.replaces && !choices.replace) throw new HttpError(409, "folderExisting");
      this.store.assertOpen();
      folder.state = "running";
      const stop = new AbortController();
      this.run = { stop, finished: this.process(folder, choices, stop.signal) };
    } catch (error) {
      this.store.release();
      throw error;
    } finally {
      this.preparing = false;
    }
  }

  async cancel(): Promise<void> {
    if (this.folder?.state !== "running") throw new HttpError(409, "cannotCancel");
    this.folder.state = "cancelling";
    this.run!.stop.abort();
    await this.run!.finished;
  }

  /** Stops the work; an open dialog no longer holds the server. */
  async close(): Promise<void> {
    this.closed.abort();
    this.run?.stop.abort();
    await this.run?.finished;
  }

  private isBusy(): boolean {
    return (
      this.preparing || this.folder?.state === "running" || this.folder?.state === "cancelling"
    );
  }

  private ask(kind: "input" | "output", current?: string): Promise<string | undefined> {
    const { signal } = this.closed;
    return new Promise((resolve, reject) => {
      const stop = () => reject(new HttpError(503, "shutdown"));
      if (signal.aborted) return stop();
      signal.addEventListener("abort", stop, { once: true });
      this.host
        .choose(kind, current)
        .then(resolve, reject)
        .finally(() => signal.removeEventListener("abort", stop));
    });
  }

  /** Never rejects: the page reads how it ended. */
  private async process(
    folder: Folder,
    choices: FolderChoices,
    signal: AbortSignal
  ): Promise<void> {
    const { inputDirectory, outputDirectory, books } = folder;
    const { jobs, replace } = choices;
    try {
      await fs.mkdir(outputDirectory, { recursive: true });
      const exclusive = !replace && (await supportsLinks(outputDirectory));
      const report = await runBatch(
        { ...batchArguments(inputDirectory, outputDirectory), jobs, overwrite: replace },
        {
          signal,
          onBook: ({ name, state, outputPublished, sizes, error }: BatchProgress) => {
            const book = books.find((item) => item.name === name)!;
            const stopped = state === "failed" && signal.aborted && !outputPublished;
            book.state = stopped ? "skipped" : state;
            if (state === "success") book.outputBytes = sizes?.outputBytes;
            else if (!stopped) book.error = error?.slice(0, 600);
          },
          runBook: async (target, { onReport }) => {
            // Without hard links, look again just before: nobody agreed to replace a file.
            if (!replace && !exclusive && (await exists(target.output)))
              throw new Error(`Output already exists: ${path.basename(target.output)}`);
            const book = books.find(({ name }) => name === path.basename(target.input))!;
            const extra = exclusive ? ["--no-overwrite"] : [];
            await this.optimize(target, extra, choices, signal, book, onReport);
          },
        }
      );
      folder.state = report.success ? "success" : "failed";
    } catch (error) {
      if (signal.aborted) folder.state = "cancelled";
      else {
        folder.state = "failed";
        folder.errorCode = "processingFailed";
        folder.error = (error instanceof Error ? error.message : String(error)).slice(0, 1500);
      }
      for (const book of books) if (book.state === "waiting") book.state = "skipped";
    } finally {
      folder.replaces = await someExist(folder.targets);
      this.store.release();
    }
  }

  /** Runs the command line for a book, in a private directory. */
  private async optimize(
    target: Args,
    extra: readonly string[],
    { preset, options }: FolderChoices,
    signal: AbortSignal,
    book: FolderBook,
    onReport: (report: PipelineReport) => void
  ): Promise<void> {
    const owned = await createOwned(path.join(this.store.directory, "folder-"));
    try {
      signal.throwIfAborted();
      const runId = randomUUID();
      const startedAt = new Date().toISOString();
      const { ended, stop } = startPipeline({
        directory: owned.directory,
        runId,
        pipelinePath: this.pipelinePath,
        timeoutMs: (options.minutes ?? DEFAULT_MINUTES) * 60_000,
        args: [
          ...["-i", target.input, "-o", target.output],
          ...["--report-json", target.reportJson!, "--report-html", target.reportHtml!],
          ...extra,
          ...optimizationArguments(owned.directory, { ...options, preset }),
        ],
      });
      const cancel = () => void stop("cancelled").catch(() => undefined);
      signal.addEventListener("abort", cancel, { once: true });
      const { code, reason } = await ended.finally(() =>
        signal.removeEventListener("abort", cancel)
      );
      // A process that was killed could not clean its files.
      if (code !== 0) await cleanInterruptedOutput(target.output, runId);
      const report = await readReport(target.reportJson!, startedAt);
      if (report) onReport(report);
      if (code === 0 && report?.success) return;
      if (reason === "timeout") {
        book.errorCode = reason;
        throw new Error("The processing time limit was exceeded.");
      }
      const message = report?.error ?? "The book could not be processed.";
      throw new Error(message.split(owned.directory + path.sep).join(""));
    } finally {
      await this.store.remove(owned);
    }
  }
}
