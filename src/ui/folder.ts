import { constants, type Dirent } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { planBatch, runBatch, type BatchProgress } from "../batch.js";
import type { Args } from "../types.js";
import { assertDistinctPathSet } from "../utils/output-transaction.js";
import { removeAbandonedWatchLock } from "../utils/watch-lock.js";
import { optimizeBook, StoppedBook, type RunContext } from "./folder-book.js";
import { findOldVersions, removeOldVersions } from "./folder-storage.js";
import type { BookChoices, FolderView, StorageView, WatchView } from "./folder-types.js";
import { watchFolder, type WatchChoices } from "./folder-watch.js";
import { HttpError } from "./http.js";
import type { JobStore } from "./jobs.js";
import { imagesPerBook } from "./limits.js";
import type { RunSettings } from "./process.js";

/** What only the desktop application can do. The page never chooses a path by itself. */
export interface FolderHost {
  /** Shows the folder dialog of the system; undefined when the user cancels it. */
  choose: (kind: "input" | "output", current: string | undefined) => Promise<string | undefined>;
  /** Shows a folder in the file manager. */
  reveal: (directory: string) => Promise<void>;
}
/** The folders that the user can choose; the results of a watched folder have their own. */
export type FolderKind = "input" | "output" | "watch";
type Directories = Record<FolderKind, string>;
interface Folder {
  view: FolderView;
  directories: Directories;
  /** Files that a run would write. */
  targets: string[];
  /** The batch refuses these books or this output folder; the watcher has its own rules. */
  refused: boolean;
  /** Results of each watched book, by name. */
  results: Map<string, string>;
}
export interface FolderChoices extends BookChoices {
  /** Books processed at the same time. */
  jobs: number;
  /** The user accepts to replace earlier results. */
  replace: boolean;
}

/** Summary written beside the results, with the JSON one. */
const REPORT = "batch-report.html";
const OUTPUT = "optimized";
/** The last preview of the cleanup, private to the interface. */
const PLAN = "storage-plan.json";

const shown = (directory: string): string => {
  const home = os.homedir() + path.sep;
  return directory.startsWith(home) ? path.join("~", directory.slice(home.length)) : directory;
};
const batchArguments = ({ input, output }: Directories) =>
  ({
    batch: input,
    outputDir: output,
    reportHtml: path.join(output, REPORT),
  }) as Args;
const succeeds = (action: Promise<unknown>): Promise<boolean> =>
  action.then(
    () => true,
    () => false
  );
const exists = (file: string): Promise<boolean> => succeeds(fs.lstat(file));
const someExist = async (files: readonly string[]): Promise<boolean> =>
  (await Promise.all(files.map(exists))).includes(true);

/** The results of a watched folder go beside it: they cannot be inside. */
async function usualDirectories(input: string): Promise<Directories> {
  const parent = path.dirname(input);
  // Nothing can be created beside the root of an external drive.
  const writable = parent !== input && (await succeeds(fs.access(parent, constants.W_OK)));
  const name = `${path.basename(input) || "books"}-${OUTPUT}`;
  return {
    input,
    output: path.join(input, OUTPUT),
    watch: path.join(writable ? parent : os.homedir(), name),
  };
}

async function readFolder(directories: Directories): Promise<Folder> {
  const { input, output, watch } = directories;
  const entries = await fs.readdir(input, { withFileTypes: true }).catch(() => undefined);
  if (!entries) throw new HttpError(400, "folderRefused");
  // Some applications keep a book as a folder whose name also ends with ".epub".
  const isBook = (entry: Dirent) =>
    !entry.isDirectory() && /\.epub$/i.test(entry.name) && !entry.name.startsWith("._");
  const books = entries.filter(isBook);
  // The same plan as the command line, which refuses unsafe files before anything is written. A
  // folder to watch can still be empty.
  const plan = books.length
    ? await planBatch(batchArguments(directories)).catch(() => undefined)
    : undefined;
  const targets = plan
    ? [
        ...[plan.reportJson, plan.reportHtml!],
        ...plan.books.flatMap((book) => [book.output, book.reportJson, book.reportHtml!]),
      ]
    : [];
  return {
    ...{ directories, targets, results: new Map() },
    refused: books.length > 0 && !plan,
    view: {
      input: shown(input),
      output: shown(output),
      watchOutput: shown(watch),
      replaces: await someExist(targets),
      state: "ready",
      books: await Promise.all(
        books
          .filter((entry) => entry.isFile())
          .sort((a, b) => a.name.localeCompare(b.name))
          .map(async ({ name }) => ({
            name,
            bytes: (await fs.lstat(path.join(input, name))).size,
            state: "waiting" as const,
          }))
      ),
    },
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

/**
 * Works on a whole folder of this computer, for the desktop application. It is the batch, the
 * watcher and the storage cleanup of the command line, one at a time.
 */
export class FolderRuns {
  private readonly host: FolderHost;
  private readonly store: JobStore;
  private readonly settings: RunSettings;
  private readonly closed = new AbortController();
  private folder?: Folder;
  /** A dialog is open, or the folder is being checked before a run. */
  private preparing = false;
  private run?: { stop: AbortController; finished: Promise<void> };

  constructor(host: FolderHost, store: JobStore, settings: RunSettings = {}) {
    this.host = host;
    this.store = store;
    this.settings = settings;
  }

  view(): FolderView | null {
    return this.folder?.view ?? null;
  }

  /** Lets the user choose the folder of books, or where the results go. */
  async choose(kind: FolderKind): Promise<void> {
    const current = this.folder?.directories;
    if (kind !== "input" && !current) throw new HttpError(404, "notFound");
    if (this.isBusy()) throw new HttpError(409, "busy");
    this.preparing = true;
    try {
      const chosen = await this.ask(kind === "input" ? "input" : "output", current?.[kind]);
      if (!chosen) return;
      // A link chosen by the user leads to a real folder; the command line refuses links.
      const directory = await fs.realpath(chosen).catch(() => {
        throw new HttpError(400, "folderRefused");
      });
      if (kind === "watch")
        try {
          assertDistinctPathSet([current!.input, directory]);
        } catch {
          throw new HttpError(400, "watchOutputRefused");
        }
      const folder = await readFolder(
        kind === "input" ? await usualDirectories(directory) : { ...current!, [kind]: directory }
      );
      if (kind === "output" && folder.refused) throw new HttpError(400, "folderRefused");
      this.folder = folder;
    } finally {
      this.preparing = false;
    }
  }

  forget(): void {
    if (this.isBusy()) throw new HttpError(409, "busy");
    this.folder = undefined;
  }

  /** Shows a folder of results, or the one of a watched book. */
  async reveal(kind: "output" | "watch", book?: string): Promise<void> {
    const directory =
      book === undefined ? this.folder?.directories[kind] : this.folder?.results.get(book);
    if (!directory || !(await exists(directory))) throw new HttpError(404, "notFound");
    await this.host.reveal(directory);
  }

  async start(choices: FolderChoices): Promise<void> {
    await this.launch(async (current) => {
      // Books and results may have changed since the folder was chosen.
      const folder = await readFolder(current.directories);
      this.folder = folder;
      if (folder.refused) throw new HttpError(400, "folderRefused");
      if (!folder.view.books.length) throw new HttpError(400, "folderEmpty");
      if (folder.view.replaces && !choices.replace) throw new HttpError(409, "folderExisting");
      return (signal) => {
        folder.view.state = "running";
        return this.process(folder, choices, signal);
      };
    });
  }

  /** Optimizes the books of the folder, then each new one, until the user stops it. */
  async watch(choices: WatchChoices): Promise<void> {
    await this.launch(async (current) => {
      const folder = await readFolder(current.directories);
      this.folder = folder;
      const { input, watch: output } = folder.directories;
      return (signal) => {
        const view: WatchView = { state: "running", books: [], total: 0 };
        folder.view.watch = view;
        const context = this.context(signal);
        return watchFolder(view, folder.results, { input, output }, choices, context);
      };
    });
  }

  /** Looks for the old versions of the watched books, without touching them. */
  async findVersions(keep: number): Promise<void> {
    await this.launch(async ({ view, directories }) => {
      const found = await exists(directories.watch);
      return async (signal) => {
        const nothing = { books: [], versions: 0, bytes: 0, untouched: 0 };
        const storage: StorageView = { state: found ? "searching" : "ready", keep, ...nothing };
        // The page shows the last task only.
        Object.assign(view, { state: "ready", watch: undefined, storage });
        if (found)
          await findOldVersions(storage, directories.watch, this.plan(), this.context(signal));
      };
    });
  }

  /** Deletes the versions that the last search announced. */
  async removeVersions(): Promise<void> {
    await this.launch(async ({ view, directories }) => {
      const { storage } = view;
      if (storage?.state !== "ready" || !storage.versions) throw new HttpError(409, "storageStale");
      return (signal) => {
        storage.state = "removing";
        return removeOldVersions(storage, directories.watch, this.plan(), this.context(signal));
      };
    });
  }

  /** The user confirms that nothing else works in the results folder of a killed watcher. */
  async unlock(): Promise<void> {
    if (this.isBusy()) throw new HttpError(409, "busy");
    const folder = this.folder;
    if (!folder?.view.watch?.locked && !folder?.view.storage?.locked)
      throw new HttpError(404, "notFound");
    try {
      await removeAbandonedWatchLock(folder.directories.watch);
    } catch (error) {
      // The other watcher may have ended in the meantime.
      if ((error as NodeJS.ErrnoException).code !== "ENOENT")
        throw new HttpError(409, "watchInUse");
    }
    folder.view.watch = folder.view.storage = undefined;
  }

  async cancel(): Promise<void> {
    const { run } = this;
    const view = this.folder?.view;
    // Stopping in the middle of a removal would leave files to sort by hand.
    if (!run || !view || run.stop.signal.aborted || view.storage?.state === "removing")
      throw new HttpError(409, "cannotCancel");
    if (view.state === "running") view.state = "cancelling";
    if (view.watch?.state === "running") view.watch.state = "stopping";
    run.stop.abort();
    await run.finished;
  }

  /** Stops the work; an open dialog no longer holds the server. */
  async close(): Promise<void> {
    this.closed.abort();
    this.run?.stop.abort();
    await this.run?.finished;
  }

  private isBusy(): boolean {
    return this.preparing || this.run !== undefined;
  }
  private plan(): string {
    return path.join(this.store.directory, PLAN);
  }
  /** `books` is how many of them are processed at the same time. */
  private context(signal: AbortSignal, books = 1): RunContext {
    const imageConcurrency = imagesPerBook(this.settings.imageConcurrency ?? 1, books);
    return { ...this.settings, imageConcurrency, store: this.store, signal };
  }

  /** Starts one task on the folder once `prepare` accepted it. The task never rejects. */
  private async launch(
    prepare: (folder: Folder) => Promise<(signal: AbortSignal) => Promise<void>>
  ): Promise<void> {
    if (!this.folder) throw new HttpError(404, "notFound");
    if (this.isBusy()) throw new HttpError(409, "busy");
    this.store.reserve();
    this.preparing = true;
    try {
      const task = await prepare(this.folder);
      this.store.assertOpen();
      const stop = new AbortController();
      const finished = task(stop.signal).finally(() => {
        this.run = undefined;
        this.store.release();
      });
      this.run = { stop, finished };
    } catch (error) {
      this.store.release();
      throw error;
    } finally {
      this.preparing = false;
    }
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

  /** Optimizes every book with the batch of the command line, and a process for each one. */
  private async process(
    { view, directories, targets }: Folder,
    choices: FolderChoices,
    signal: AbortSignal
  ): Promise<void> {
    const { books } = view;
    const { jobs, replace } = choices;
    try {
      await fs.mkdir(directories.output, { recursive: true });
      const exclusive = !replace && (await supportsLinks(directories.output));
      const report = await runBatch(
        { ...batchArguments(directories), jobs, overwrite: replace },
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
            const extra = exclusive ? ["--no-overwrite"] : [];
            try {
              await optimizeBook(this.context(signal, jobs), target, choices, extra, onReport);
            } catch (error) {
              if (error instanceof StoppedBook && error.reason === "timeout")
                books.find(({ name }) => name === path.basename(target.input))!.errorCode =
                  error.reason;
              throw error;
            }
          },
        }
      );
      view.state = report.success ? "success" : "failed";
    } catch (error) {
      if (signal.aborted) view.state = "cancelled";
      else {
        view.state = "failed";
        view.errorCode = "processingFailed";
        view.error = (error instanceof Error ? error.message : String(error)).slice(0, 1500);
      }
      for (const book of books) if (book.state === "waiting") book.state = "skipped";
    } finally {
      view.replaces = await someExist(targets);
    }
  }
}
