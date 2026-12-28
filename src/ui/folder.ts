import type { Dirent } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { planBatch, type BatchProgress } from "../batch.js";
import type { Args, Preset } from "../types.js";
import { watchInterruptedOutputs } from "../utils/output-transaction.js";
import { HttpError } from "./http.js";
import { createOwned, type JobStore, type OwnedDirectory } from "./jobs.js";
import type { UiOptions } from "./options.js";
import { optimizationArguments, startPipeline, type PipelineProcess } from "./process.js";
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
  error?: string;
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
/** The same plan as the command line, which refuses unsafe files before anything is written. */
const planFolder = (inputDirectory: string, outputDirectory: string) =>
  planBatch({
    batch: inputDirectory,
    outputDir: outputDirectory,
    reportHtml: path.join(outputDirectory, REPORT),
  } as Args);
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
  const plan = await planFolder(inputDirectory, outputDirectory).catch(() => {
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

/** Optimizes a whole folder of this computer with the batch command, for the desktop application. */
export class FolderRuns {
  private readonly host: FolderHost;
  private readonly store: JobStore;
  private readonly pipelinePath?: string;
  private readonly closed = new AbortController();
  private folder?: Folder;
  /** A dialog is open, or the folder is being checked before a run. */
  private preparing = false;
  private process?: PipelineProcess;
  private finished?: Promise<void>;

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

  async start({ preset, options, jobs, replace }: FolderChoices): Promise<void> {
    if (!this.folder) throw new HttpError(404, "notFound");
    if (this.preparing) throw new HttpError(409, "busy");
    this.store.reserve();
    this.preparing = true;
    let directory: OwnedDirectory | undefined;
    try {
      const { inputDirectory, outputDirectory } = this.folder;
      // Books and results may have changed since the folder was chosen.
      const folder = await readFolder(inputDirectory, outputDirectory);
      this.folder = folder;
      if (folder.replaces && !replace) throw new HttpError(409, "folderExisting");
      const { books } = await planFolder(inputDirectory, outputDirectory);
      const clean = await watchInterruptedOutputs(books.map((book) => book.output));
      directory = await createOwned(path.join(this.store.directory, "folder-"));
      this.store.assertOpen();
      this.process = startPipeline({
        directory: directory.directory,
        pipelinePath: this.pipelinePath,
        onMessage: (message) => this.follow(folder, message),
        args: [
          ...["--batch", inputDirectory, "--output-dir", outputDirectory],
          ...["--jobs", String(jobs), "--report-html", path.join(outputDirectory, REPORT)],
          ...(replace ? [] : ["--no-overwrite"]),
          ...optimizationArguments(directory.directory, { ...options, preset }),
        ],
      });
      folder.state = "running";
      this.finished = this.settle(folder, this.process, directory, clean);
    } catch (error) {
      if (directory) await this.store.remove(directory);
      this.store.release();
      throw error;
    } finally {
      this.preparing = false;
    }
  }

  async cancel(): Promise<void> {
    if (this.folder?.state !== "running") throw new HttpError(409, "cannotCancel");
    this.folder.state = "cancelling";
    await this.process!.stop("cancelled");
    await this.finished;
  }

  /** Stops the work; an open dialog no longer holds the server. */
  async close(): Promise<void> {
    this.closed.abort();
    if (!this.isActive()) return;
    await this.process!.stop("cancelled");
    await this.finished;
  }

  private isActive(): boolean {
    return this.folder?.state === "running" || this.folder?.state === "cancelling";
  }

  private isBusy(): boolean {
    return this.preparing || this.isActive();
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

  private follow(folder: Folder, message: unknown): void {
    const { name, state, sizes, error } = message as Partial<BatchProgress>;
    if (name === undefined) {
      folder.error = error?.slice(0, 1500);
      return;
    }
    const book = folder.books.find((item) => item.name === name);
    if (!book || !state) return;
    book.state = state;
    if (state === "success") book.outputBytes = sizes?.outputBytes;
    else if (state === "failed") book.error = error?.slice(0, 600);
  }

  private async settle(
    folder: Folder,
    { ended }: PipelineProcess,
    directory: OwnedDirectory,
    clean: () => Promise<void>
  ): Promise<void> {
    try {
      const { code, reason } = await ended;
      const unfinished = folder.books.filter(({ state }) => ["waiting", "running"].includes(state));
      for (const book of unfinished) book.state = "skipped";
      try {
        // Only a killed run leaves files behind; a finished one has cleaned its own.
        if (unfinished.length) await clean();
      } finally {
        await this.store.remove(directory);
      }
      if (reason) folder.state = "cancelled";
      else {
        folder.state = code === 0 && !unfinished.length ? "success" : "failed";
        if (unfinished.length) folder.errorCode = "processingFailed";
      }
    } catch {
      folder.state = "failed";
      folder.errorCode = "processingFailed";
    } finally {
      folder.replaces = await someExist(folder.targets);
      this.store.release();
    }
  }
}
