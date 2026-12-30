import fs, { type FileHandle } from "node:fs/promises";
import { constants, type Stats } from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { Preset } from "../types.js";
import { safeStem } from "./file-names.js";
import { HttpError } from "./http.js";
import type { JobView } from "./job-view.js";
import { MAX_BOOKS } from "./limits.js";
import { pickOptions, type UiOptions } from "./options.js";
import type { UiKey } from "./translations.js";
import type { RunSettings } from "./process.js";
import { runUiWorker, type UiMode, type UiResult, type UiWorker } from "./worker.js";

/** Half of the temporary storage given to the Docker service; the rest is for the current book. */
const MAX_KEPT = 512 * 1024 * 1024;
const ROOT_PREFIX = "epub-ui-";
const JOB_FILES = new Set(["input.epub", "optimized.epub", "report.json", "report.html"]);

/** A directory created by this process; `owner` tells when it was replaced by another one. */
export interface OwnedDirectory {
  directory: string;
  owner: Stats;
}
export interface Job extends UiOptions, OwnedDirectory {
  id: string;
  name: string;
  preset: Preset;
  mode: UiMode;
  /** The uploaded book was removed to make room for the next ones. */
  originalRemoved?: true;
  /** Validated result to keep unless the WebP version being built is lighter. */
  previous?: OwnedDirectory & { result: UiResult };
  /** Why a WebP version did not replace the result. */
  webpRefused?: "heavier" | "failed";
  state: JobView["state"];
  stage: string;
  result?: UiResult;
  worker?: UiWorker;
  finished?: Promise<void>;
  downloads: number;
}
export interface Upload {
  name: string;
  preset: Preset;
  mode: UiMode;
  options: UiOptions;
  /** Add the book to the current series instead of replacing its results. */
  keep: boolean;
  /** Announced size in bytes; 0 when unknown. */
  length: number;
  content: AsyncIterable<Buffer | string>;
}
export interface JobStoreOptions extends Pick<RunSettings, "imageConcurrency" | "onProcess"> {
  maxUpload: number;
  tempParent?: string;
  maxKeptBytes?: number;
  worker?: typeof runUiWorker;
}

async function checkOwned({ directory, owner }: OwnedDirectory): Promise<void> {
  const current = await fs.lstat(directory);
  if (!current.isDirectory() || current.dev !== owner.dev || current.ino !== owner.ino)
    throw new Error("Refusing cleanup of a replaced UI directory.");
}
export async function createOwned(prefix: string): Promise<OwnedDirectory> {
  const directory = await fs.mkdtemp(prefix);
  return { directory, owner: await fs.lstat(directory) };
}
async function removeOwned(target: OwnedDirectory): Promise<void> {
  await checkOwned(target);
  await fs.rm(target.directory, { recursive: true });
}
const failure = (errorCode: UiKey): UiResult => ({
  success: false,
  errorCode,
  reports: { json: false, html: false },
});
/** An optimized book that can be downloaded. */
export const hasOutput = (job: Job): boolean => job.state === "success" && job.mode === "optimize";
/** A finished book may be tried again with WebP when it missed its maximum size without it. */
const mayTryWebp = (job: Job): boolean =>
  job.state === "success" &&
  !job.webp &&
  !job.webpRefused &&
  !job.originalRemoved &&
  job.result?.summary?.target?.webpSuggested === true;

export function describeJob(job: Job): JobView {
  return {
    id: job.id,
    name: job.name,
    preset: job.preset,
    mode: job.mode,
    ...pickOptions(job),
    webpRetry: job.previous ? "running" : mayTryWebp(job) ? "available" : job.webpRefused,
    state: job.state,
    stage: job.stage,
    summary: job.result?.summary,
    diagnosis: job.result?.diagnosis,
    validation: job.result?.validation,
    comparisons: job.result?.comparisons?.map((pair) => ({
      ssim: pair.ssim,
      operations: pair.operations,
      fallback: pair.fallback,
      beforeBytes: pair.beforeBytes,
      afterBytes: pair.afterBytes,
    })),
    error: job.result?.error,
    errorCode: job.result?.errorCode,
    reports: job.result?.reports,
  };
}

/** The books of the current series and their files, in a private temporary directory. */
export class JobStore {
  readonly directory: string;
  /** Private directories of this process: the usual one first, then those of chosen folders. */
  private readonly roots: [OwnedDirectory, ...OwnedDirectory[]];
  /** Where new books go. */
  private root: OwnedDirectory;
  private chosen?: string;
  private readonly options: JobStoreOptions;
  /** In upload order; one job at most is active. */
  private readonly jobs = new Map<string, Job>();
  private busy = false;
  private closing = false;

  private constructor(root: OwnedDirectory, options: JobStoreOptions) {
    this.directory = root.directory;
    this.roots = [root];
    this.root = root;
    this.options = options;
  }

  static async create(options: JobStoreOptions): Promise<JobStore> {
    const root = await createOwned(path.join(options.tempParent ?? os.tmpdir(), ROOT_PREFIX));
    await fs.chmod(root.directory, 0o700);
    return new JobStore(root, options);
  }

  /** Folder chosen by the user for the working files. */
  get workFolder(): string | undefined {
    return this.chosen;
  }

  /** Private directory for the working files of the moment. */
  get workingDirectory(): string {
    return this.root.directory;
  }

  /** Processes the next books in another folder; the results already there stay in place. */
  async setWorkFolder(folder: string | undefined): Promise<void> {
    if (folder === undefined) {
      this.root = this.roots[0];
      this.chosen = undefined;
    } else {
      try {
        const parent = await fs.realpath(folder);
        this.root = await createOwned(path.join(parent, ROOT_PREFIX));
        this.chosen = parent;
      } catch {
        throw new HttpError(400, "workFolderRefused");
      }
      this.roots.push(this.root);
    }
    // A chosen folder that no longer holds any book is left clean.
    for (const root of this.roots.slice(1)) {
      if (root === this.root || this.all().some((job) => this.rootOf(job) === root)) continue;
      this.roots.splice(this.roots.indexOf(root), 1);
      if (await this.isPresent(root)) await removeOwned(root);
    }
  }

  /** Creates a private directory where the next book is processed. */
  async createDirectory(prefix: string, root = this.root): Promise<OwnedDirectory> {
    await this.checkRoot(root);
    return createOwned(path.join(root.directory, prefix));
  }

  /** A new place in the chosen folder for the extracted files that the user wants to keep. */
  keptDirectory(book: string): string | undefined {
    if (!this.chosen) return undefined;
    const name = safeStem(book).slice(0, 80).trim().replace(/^\.+/, "_") || "book";
    return path.join(this.chosen, `${name}-files-${randomUUID().slice(0, 8)}`);
  }

  all(): Job[] {
    return [...this.jobs.values()];
  }

  get(id: string | undefined): Job {
    const job = id === undefined ? undefined : this.jobs.get(id);
    if (!job) throw new HttpError(404, "notFound");
    return job;
  }

  /** Keeps the files of these jobs in place while `action` reads them. */
  async hold<T>(jobs: Job[], action: () => Promise<T>): Promise<T> {
    for (const job of jobs) job.downloads++;
    try {
      return await action();
    } finally {
      for (const job of jobs) job.downloads--;
    }
  }

  async checkFiles(job: Job): Promise<void> {
    await this.checkRoot(this.rootOf(job));
    await checkOwned(job);
  }

  /** Opens a finished file of a job; the caller closes it. */
  async open(job: Job, name: string): Promise<{ input: FileHandle; size: number }> {
    await this.checkFiles(job);
    const input = await fs.open(
      path.join(job.directory, name),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
    );
    try {
      const stat = await input.stat();
      if (!stat.isFile() || stat.nlink !== 1) throw new HttpError(409, "notAvailable");
      return { input, size: stat.size };
    } catch (error) {
      await input.close();
      throw error;
    }
  }

  /** Refuses a new book while another one is processed, or when the series is full. */
  assertAvailable(keep: boolean): void {
    const downloading = this.all().some((job) => job.downloads);
    if (this.busy || (!keep && downloading)) throw new HttpError(409, "busy");
    if (keep && this.jobs.size >= MAX_BOOKS) throw new HttpError(409, "seriesFull");
  }

  /** Refuses other work while a folder, which is not part of a series, is processed. */
  reserve(): void {
    this.assertOpen();
    if (this.busy) throw new HttpError(409, "busy");
    this.busy = true;
  }
  release(): void {
    this.busy = false;
  }

  /** Copies a book, then starts to process it. */
  async add({ name, preset, mode, options, keep, length, content }: Upload): Promise<Job> {
    this.assertAvailable(keep);
    this.busy = true;
    const earlier = this.all();
    let job: Job | undefined;
    try {
      await this.checkRoot(this.root);
      if (keep) await this.makeRoom(length);
      job = {
        id: randomUUID(),
        name,
        preset,
        mode,
        ...options,
        ...(await this.createDirectory("book-")),
        state: "uploading",
        stage: "Upload",
        downloads: 0,
      };
      this.jobs.set(job.id, job);
      if (!keep) await this.forget(earlier);
      await this.receive(path.join(job.directory, "input.epub"), content);
      this.launch(job);
      return job;
    } catch (error) {
      if (job) {
        this.jobs.delete(job.id);
        await this.remove(job);
      }
      this.busy = false;
      throw error;
    }
  }

  /** Optimizes a finished book again, from its original, with WebP images. */
  async retryWithWebp(job: Job): Promise<void> {
    if (this.busy || job.downloads) throw new HttpError(409, "busy");
    if (!mayTryWebp(job)) throw new HttpError(409, "notAvailable");
    this.busy = true;
    try {
      const input = path.join(job.directory, "input.epub");
      await this.checkFiles(job);
      await this.makeRoom((await fs.lstat(input)).size, job);
      // Beside the first version: files cannot move from a drive to another.
      const next = await this.createDirectory("book-", this.rootOf(job));
      await fs.rename(input, path.join(next.directory, "input.epub"));
      this.assertOpen();
      job.previous = { directory: job.directory, owner: job.owner, result: job.result! };
      Object.assign(job, next, { result: undefined });
      this.launch(job);
    } catch (error) {
      this.busy = false;
      throw error;
    }
  }

  async cancel(job: Job): Promise<void> {
    if (job.state !== "running") throw new HttpError(409, "cannotCancel");
    job.state = "cancelling";
    try {
      await job.worker?.stop();
      await job.finished;
      if (job.previous) await this.settleRetry(job);
      // A WebP version may have been completed just before the cancellation.
      else if (job.state === "cancelling") {
        job.state = "cancelled";
        job.stage = "Cancelled";
      }
    } finally {
      this.busy = false;
    }
  }

  /** Refuses any further work; the files stay until `removeAll`. */
  close(): void {
    this.closing = true;
  }
  assertOpen(): void {
    if (this.closing) throw new HttpError(503, "shutdown");
  }
  async stopAll(): Promise<void> {
    for (const job of this.all())
      if (job.worker && ["running", "cancelling"].includes(job.state)) {
        await job.worker.stop();
        await job.finished;
      }
  }
  async removeAll(): Promise<void> {
    const results = await Promise.allSettled(
      this.roots.map(async (root) => (await this.isPresent(root)) && removeOwned(root))
    );
    for (const result of results) if (result.status === "rejected") throw result.reason;
  }

  async remove(target: OwnedDirectory): Promise<void> {
    const root = this.rootOf(target);
    if (!(await this.isPresent(root))) return;
    await checkOwned(root);
    await removeOwned(target);
  }

  private rootOf({ directory }: OwnedDirectory): OwnedDirectory {
    return this.roots.find((root) => root.directory === path.dirname(directory)) ?? this.roots[0];
  }

  /** The drive of a chosen folder can go away; whatever took its place is never touched. */
  private async isPresent(root: OwnedDirectory): Promise<boolean> {
    if (root === this.roots[0]) return true;
    return checkOwned(root).then(
      () => true,
      () => false
    );
  }

  private async checkRoot(root: OwnedDirectory): Promise<void> {
    if (!(await this.isPresent(root))) throw new HttpError(409, "workFolderLost");
    await checkOwned(root);
  }

  /** Drops the results of the previous series. */
  private async forget(jobs: Job[]): Promise<void> {
    if (jobs.some((job) => job.downloads)) throw new HttpError(409, "busy");
    // Forget every old result first, so that no download can start while files are removed.
    for (const job of jobs) this.jobs.delete(job.id);
    for (const job of jobs) await this.remove(job);
  }

  private async receive(file: string, content: Upload["content"]): Promise<void> {
    const handle = await fs.open(file, "wx", 0o600);
    let size = 0;
    try {
      for await (const chunk of content) {
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        size += bytes.length;
        if (size > this.options.maxUpload) throw new HttpError(413, "tooLarge");
        let offset = 0;
        while (offset < bytes.length)
          offset += (await handle.write(bytes, offset, bytes.length - offset)).bytesWritten;
      }
    } finally {
      await handle.close();
    }
    if (!size) throw new HttpError(400, "emptyFile");
  }

  /**
   * Before another book joins the series: drop leftovers, then the oldest originals if needed.
   * A book that is processed again keeps its original, counted in `incoming`.
   */
  private async makeRoom(incoming: number, again?: Job): Promise<void> {
    const limit = this.options.maxKeptBytes ?? MAX_KEPT;
    // A book needs about three times its size: the upload, its extracted files and the result.
    const maxKept = Math.min(limit, 2 * limit - 3 * incoming);
    const originals: Array<{ job: Job; bytes: number }> = [];
    let kept = 0;
    for (const job of this.all()) {
      await checkOwned(job);
      for (const name of await fs.readdir(job.directory)) {
        const file = path.join(job.directory, name);
        if (!JOB_FILES.has(name)) {
          await fs.rm(file, { recursive: true, force: true });
          continue;
        }
        if (job === again && name === "input.epub") continue;
        const bytes = (await fs.lstat(file)).size;
        kept += bytes;
        if (name === "input.epub") originals.push({ job, bytes });
      }
    }
    // Refuse before removing anything when even that would not be enough.
    const removable = originals.filter(({ job }) => !job.downloads);
    if (kept - removable.reduce((sum, { bytes }) => sum + bytes, 0) > maxKept)
      throw new HttpError(409, "seriesFull");
    for (const { job, bytes } of removable) {
      if (kept <= maxKept) return;
      // Originals serve the image comparison and the WebP version: withdraw both first.
      if (job.result) job.result = { ...job.result, comparisons: undefined };
      job.originalRemoved = true;
      await fs.rm(path.join(job.directory, "input.epub"));
      kept -= bytes;
    }
  }

  /** Starts the worker of a job whose book is in place; `busy` is released when it ends. */
  private launch(job: Job): void {
    this.assertOpen();
    job.state = "running";
    job.stage = "Prepare";
    let done: Promise<UiResult>;
    try {
      job.worker = (this.options.worker ?? runUiWorker)({
        directory: job.directory,
        preset: job.preset,
        mode: job.mode,
        ...pickOptions(job),
        webp: job.webp || job.previous !== undefined,
        keptDirectory: job.keepFiles ? this.keptDirectory(job.name) : undefined,
        imageConcurrency: this.options.imageConcurrency,
        onProcess: this.options.onProcess,
        onStage: (stage) => {
          if (job.state === "running") job.stage = stage;
        },
      });
      done = job.worker.done.catch(() => failure("processingFailed"));
    } catch {
      job.worker = undefined;
      done = Promise.resolve(failure("cannotStart"));
    }
    job.finished = done
      .then(async (result) => {
        // A cancellation decides what becomes of the book.
        if (job.state !== "running") return;
        if (job.previous) await this.settleRetry(job, result);
        else this.finish(job, result);
      })
      .finally(() => {
        if (job.state !== "cancelling") this.busy = false;
      });
  }

  private finish(job: Job, result: UiResult): void {
    job.result = result;
    job.state = result.success ? "success" : "failed";
    job.stage = result.success ? "Complete" : "Failed";
  }

  /** Ends a WebP retry: without a lighter validated version, the previous result comes back. */
  private async settleRetry(job: Job, result?: UiResult): Promise<void> {
    const previous = job.previous!;
    const bytes = result?.success ? result.summary?.outputBytes : undefined;
    try {
      if (result && bytes !== undefined && bytes < previous.result.summary!.outputBytes) {
        await this.remove(previous);
        job.webp = true;
        this.finish(job, result);
      } else {
        await fs.rename(
          path.join(job.directory, "input.epub"),
          path.join(previous.directory, "input.epub")
        );
        await this.remove(job);
        // A cancelled retry can be started again.
        if (result) job.webpRefused = result.success ? "heavier" : "failed";
        Object.assign(job, { directory: previous.directory, owner: previous.owner });
        this.finish(job, previous.result);
      }
    } catch {
      this.finish(job, failure("processingFailed"));
    }
    job.previous = undefined;
  }
}
