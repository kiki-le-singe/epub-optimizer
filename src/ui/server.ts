import http, { type IncomingMessage, type ServerResponse } from "node:http";
import fs, { type FileHandle } from "node:fs/promises";
import { constants } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { Stats } from "node:fs";
import yazl from "yazl";
import type { Preset } from "../types.js";
import { uiHtml } from "./page.js";
import { uiMessages, type UiKey } from "./translations.js";
import { readArchiveImage } from "./images.js";
import { IMAGE_SIZES, MAX_BOOKS, TARGET_SIZES, type ImageSize, type TargetSize } from "./limits.js";
import { runUiWorker, type UiMode, type UiResult, type UiWorker } from "./worker.js";

const MAX_UPLOAD = 256 * 1024 * 1024;
/** Half of the temporary storage given to the Docker service; the rest is for the current book. */
const MAX_KEPT = 512 * 1024 * 1024;
const JOB_FILES = new Set(["input.epub", "optimized.epub", "report.json", "report.html"]);
class HttpError extends Error {
  readonly status: number;
  readonly code: UiKey;
  constructor(status: number, code: UiKey) {
    super(uiMessages.en[code]);
    this.code = code;
    this.status = status;
  }
}
interface Job {
  id: string;
  name: string;
  preset: Preset;
  mode: UiMode;
  webp: boolean;
  cover: boolean;
  png: boolean;
  imageSize?: ImageSize;
  targetSize?: TargetSize;
  directory: string;
  owner: Stats;
  /** The uploaded book was removed to make room for the next ones. */
  originalRemoved?: true;
  /** Validated result to keep unless the WebP version being built is lighter. */
  previous?: { directory: string; owner: Stats; result: UiResult };
  /** Why a WebP version did not replace the result. */
  webpRefused?: "heavier" | "failed";
  state: "uploading" | "running" | "cancelling" | "cancelled" | "success" | "failed";
  stage: string;
  result?: UiResult;
  worker?: UiWorker;
  finished?: Promise<void>;
  downloads: number;
}
async function owned(directory: string, owner: Stats): Promise<void> {
  const current = await fs.lstat(directory);
  if (!current.isDirectory() || current.dev !== owner.dev || current.ino !== owner.ino)
    throw new Error("Refusing cleanup of a replaced UI directory.");
}
function equal(value: string | string[] | undefined, token: string): boolean {
  return (
    typeof value === "string" &&
    value.length === token.length &&
    Buffer.byteLength(value) === Buffer.byteLength(token) &&
    timingSafeEqual(Buffer.from(value), Buffer.from(token))
  );
}

// Names the download after the uploaded book, like batch output ("book-optimized.epub").
// The quoted ASCII fallback serves old clients; filename* carries the exact UTF-8 name.
export function attachment(filename: string): string {
  const fallback = filename.replace(/[^\x20-\x7e]|["\\%;]/g, "_");
  const encoded = encodeURIComponent(filename).replace(
    /['()*]/g,
    (char) => "%" + char.charCodeAt(0).toString(16).toUpperCase()
  );
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

/** Entry names for an archive of several books: safe on every system, and never twice the same. */
export function archiveNames(books: string[]): string[] {
  const used = new Set<string>();
  return books.map((book) => {
    const stem = book.replace(/\.epub$/i, "").replace(/[\p{Cc}\\/:*?"<>|]/gu, "_");
    for (let copy = 1; ; copy++) {
      const name = `${stem}-optimized${copy > 1 ? ` (${copy})` : ""}.epub`;
      // Some file systems ignore case and accent encoding.
      const key = name.normalize("NFC").toLowerCase();
      if (used.has(key)) continue;
      used.add(key);
      return name;
    }
  });
}

export async function startLocalUi(
  options: {
    host?: "127.0.0.1" | "0.0.0.0";
    port?: number;
    tempParent?: string;
    assetsDirectory?: string;
    maxUploadBytes?: number;
    maxKeptBytes?: number;
    worker?: typeof runUiWorker;
  } = {}
): Promise<{ url: string; directory: string; close: () => Promise<void> }> {
  if (options.host !== undefined && !["127.0.0.1", "0.0.0.0"].includes(options.host))
    throw new Error("Unsupported local UI host.");
  const maxUpload = options.maxUploadBytes ?? MAX_UPLOAD;
  if (!Number.isSafeInteger(maxUpload) || maxUpload <= 0) throw new Error("Invalid upload limit.");
  const directory = await fs.mkdtemp(path.join(options.tempParent ?? os.tmpdir(), "epub-ui-"));
  await fs.chmod(directory, 0o700);
  const owner = await fs.lstat(directory);
  const token = randomBytes(32).toString("hex");
  // Every book of the current series, in upload order; only the last one can be active.
  const jobs = new Map<string, Job>();
  let busy = false,
    closing = false;
  const requests = new Set<Promise<void>>();
  const removeJob = async (job: Pick<Job, "directory" | "owner">) => {
    await owned(directory, owner);
    await owned(job.directory, job.owner);
    await fs.rm(job.directory, { recursive: true });
  };
  /**
   * Before another book joins the series: drop leftovers, then the oldest originals if needed.
   * A book that is processed again keeps its original, counted in `incoming`.
   */
  const makeRoom = async (incoming: number, again?: Job) => {
    const limit = options.maxKeptBytes ?? MAX_KEPT;
    // A book needs about three times its size: the upload, its extracted files and the result.
    const maxKept = Math.min(limit, 2 * limit - 3 * incoming);
    const originals: Array<{ job: Job; bytes: number }> = [];
    let kept = 0;
    for (const job of jobs.values()) {
      await owned(job.directory, job.owner);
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
  };
  /** A finished book may be tried again with WebP when it missed its maximum size without it. */
  const mayTryWebp = (job: Job) =>
    job.state === "success" &&
    !job.webp &&
    !job.webpRefused &&
    !job.originalRemoved &&
    job.result?.summary?.target?.webpSuggested === true;
  const view = (job: Job) => ({
    id: job.id,
    name: job.name,
    preset: job.preset,
    mode: job.mode,
    webp: job.webp,
    cover: job.cover,
    png: job.png,
    imageSize: job.imageSize,
    targetSize: job.targetSize,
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
  });
  /** Opens a finished file of a job; the caller closes it. */
  const openFile = async (job: Job, name: string): Promise<{ input: FileHandle; size: number }> => {
    await owned(directory, owner);
    await owned(job.directory, job.owner);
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
  };
  /** Streams every optimized book of the series as one ZIP, without writing it to disk. */
  const sendArchive = async (res: ServerResponse) => {
    const ready = [...jobs.values()].filter(
      (job) => job.state === "success" && job.mode === "optimize"
    );
    if (!ready.length) throw new HttpError(409, "notAvailable");
    for (const job of ready) job.downloads++;
    const inputs: FileHandle[] = [];
    const streams: Readable[] = [];
    try {
      const names = archiveNames(ready.map((job) => job.name));
      const sizes: number[] = [];
      for (const job of ready) {
        const { input, size } = await openFile(job, "optimized.epub");
        inputs.push(input);
        sizes.push(size);
      }
      const zip = new yazl.ZipFile();
      const output = zip.outputStream as Readable;
      zip.on("error", (error: Error) => output.destroy(error));
      for (const [index, input] of inputs.entries())
        // EPUBs are compressed already: storing them keeps the total size known in advance.
        zip.addReadStreamLazy(
          names[index]!,
          { compress: false, size: sizes[index]! },
          (callback) => {
            const stream = input.createReadStream({ autoClose: false });
            streams.push(stream);
            callback(null, stream);
          }
        );
      const total = await new Promise<number>((resolve) =>
        // The published types omit the size given to this callback.
        zip.end({ forceZip64Format: false, comment: "" }, resolve as () => void)
      );
      res.writeHead(200, {
        "Content-Type": "application/zip",
        "Content-Disposition": attachment("optimized-books.zip"),
        "Content-Length": total,
      });
      await pipeline(output, res);
    } finally {
      for (const stream of streams) stream.destroy();
      for (const input of inputs) await input.close();
      for (const job of ready) job.downloads--;
    }
  };
  const json = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify(body));
  };
  /** Ends a WebP retry: without a lighter validated version, the previous result comes back. */
  const settleRetry = async (job: Job, result?: UiResult) => {
    const previous = job.previous!;
    const bytes = result?.success ? result.summary?.outputBytes : undefined;
    try {
      if (bytes !== undefined && bytes < previous.result.summary!.outputBytes) {
        await removeJob(previous);
        job.webp = true;
        job.result = result;
      } else {
        await fs.rename(
          path.join(job.directory, "input.epub"),
          path.join(previous.directory, "input.epub")
        );
        await removeJob(job);
        Object.assign(job, previous);
        // A cancelled retry can be started again.
        if (result) job.webpRefused = result.success ? "heavier" : "failed";
      }
      job.state = "success";
      job.stage = "Complete";
    } catch {
      job.result = {
        success: false,
        errorCode: "processingFailed",
        reports: { json: false, html: false },
      };
      job.state = "failed";
      job.stage = "Failed";
    }
    job.previous = undefined;
  };
  /** Starts the worker of a job that is ready to run; `busy` is released when it ends. */
  const launch = (job: Job) => {
    const finish = async (result: UiResult) => {
      // A cancellation decides what becomes of the book.
      if (job.state !== "running") return;
      if (job.previous) {
        await settleRetry(job, result);
        return;
      }
      job.result = result;
      job.state = result.success ? "success" : "failed";
      job.stage = result.success ? "Complete" : "Failed";
    };
    const failure = (errorCode: UiKey): UiResult => ({
      success: false,
      errorCode,
      reports: { json: false, html: false },
    });
    let done: Promise<UiResult>;
    try {
      job.worker = (options.worker ?? runUiWorker)({
        directory: job.directory,
        preset: job.preset,
        mode: job.mode,
        webp: job.webp || job.previous !== undefined,
        cover: job.cover,
        png: job.png,
        imageSize: job.imageSize,
        targetSize: job.targetSize,
        onStage: (stage) => {
          if (job.state === "running") job.stage = stage;
        },
      });
      done = job.worker.done.catch(() => failure("processingFailed"));
    } catch {
      job.worker = undefined;
      done = Promise.resolve(failure("cannotStart"));
    }
    job.finished = done.then(finish).finally(() => {
      if (job.state !== "cancelling") busy = false;
    });
  };
  /** Optimizes a finished book again, from its original, with WebP images. */
  const retryWithWebp = async (res: ServerResponse, job: Job) => {
    if (busy || job.downloads) throw new HttpError(409, "busy");
    if (!mayTryWebp(job)) throw new HttpError(409, "notAvailable");
    busy = true;
    try {
      const input = path.join(job.directory, "input.epub");
      await owned(directory, owner);
      await owned(job.directory, job.owner);
      await makeRoom((await fs.lstat(input)).size, job);
      const next = await fs.mkdtemp(path.join(directory, "book-"));
      const nextOwner = await fs.lstat(next);
      await fs.rename(input, path.join(next, "input.epub"));
      if (closing) throw new HttpError(503, "shutdown");
      job.previous = { directory: job.directory, owner: job.owner, result: job.result! };
      Object.assign(job, { directory: next, owner: nextOwner, result: undefined });
    } catch (error) {
      busy = false;
      throw error;
    }
    job.state = "running";
    job.stage = "Prepare";
    launch(job);
    json(res, 202, view(job));
  };
  const upload = async (
    req: IncomingMessage,
    res: ServerResponse,
    preset: Preset,
    mode: UiMode,
    images: Pick<Job, "webp" | "cover" | "png" | "imageSize" | "targetSize">,
    keep: boolean
  ) => {
    const previous = [...jobs.values()];
    const downloading = () => previous.some((job) => job.downloads);
    if (busy || (!keep && downloading())) throw new HttpError(409, "busy");
    if (keep && previous.length >= MAX_BOOKS) throw new HttpError(409, "seriesFull");
    if (req.headers["content-type"] !== "application/epub+zip")
      throw new HttpError(415, "uploadType");
    let name: string;
    try {
      name = decodeURIComponent(String(req.headers["x-epub-name"] ?? ""));
    } catch {
      throw new HttpError(400, "invalidName");
    }
    if (!name || name.length > 255 || /[\p{Cc}/\\]/u.test(name) || !/\.epub$/i.test(name))
      throw new HttpError(400, "invalidName");
    const length = req.headers["content-length"];
    if (length !== undefined && (!/^\d+$/.test(length) || Number(length) > maxUpload))
      throw new HttpError(413, "tooLarge");
    busy = true;
    let job: Job | undefined;
    try {
      await owned(directory, owner);
      if (keep) await makeRoom(Number(req.headers["content-length"]) || 0);
      const next = await fs.mkdtemp(path.join(directory, "book-"));
      job = {
        id: randomUUID(),
        name,
        preset,
        mode,
        ...images,
        directory: next,
        owner: await fs.lstat(next),
        state: "uploading",
        stage: "Upload",
        downloads: 0,
      };
      jobs.set(job.id, job);
      if (!keep) {
        if (downloading()) throw new HttpError(409, "busy");
        // Forget every old result first, so that no download can start while files are removed.
        for (const old of previous) jobs.delete(old.id);
        for (const old of previous) await removeJob(old);
      }
      const handle = await fs.open(path.join(next, "input.epub"), "wx", 0o600);
      let size = 0;
      try {
        for await (const chunk of req.iterator({ destroyOnReturn: false })) {
          const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          size += bytes.length;
          if (size > maxUpload) throw new HttpError(413, "tooLarge");
          let offset = 0;
          while (offset < bytes.length)
            offset += (await handle.write(bytes, offset, bytes.length - offset)).bytesWritten;
        }
      } finally {
        await handle.close();
      }
      if (!size) throw new HttpError(400, "emptyFile");
      if (closing) throw new HttpError(503, "shutdown");
      job.state = "running";
      job.stage = "Prepare";
      launch(job);
      json(res, 202, view(job));
    } catch (error) {
      if (job) {
        jobs.delete(job.id);
        await removeJob(job);
      }
      busy = false;
      throw error;
    }
  };
  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
    );
    const host = req.headers.host ?? "";
    if (!/^(localhost|127\.0\.0\.1)(:\d{1,5})?$/i.test(host)) throw new HttpError(403, "localOnly");
    let origin: URL;
    try {
      origin = new URL(`http://${host}`);
    } catch {
      throw new HttpError(403, "invalidAddress");
    }
    if (!req.url?.startsWith("/") || req.url.startsWith("//"))
      throw new HttpError(400, "invalidAddress");
    const url = new URL(req.url, origin);
    const cookieName = `epub_ui_${origin.port || "80"}`;
    if (closing) throw new HttpError(503, "shutdown");
    if (req.method === "GET" && url.pathname === "/") {
      res.setHeader("Set-Cookie", `${cookieName}=${token}; HttpOnly; SameSite=Strict; Path=/`);
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(uiHtml(token, maxUpload));
      return;
    }
    if (req.method === "GET" && ["/app.js", "/app.css"].includes(url.pathname)) {
      res.writeHead(200, {
        "Content-Type": url.pathname.endsWith(".js")
          ? "text/javascript; charset=utf-8"
          : "text/css; charset=utf-8",
      });
      const assets =
        options.assetsDirectory ?? fileURLToPath(new URL("../../ui-assets/", import.meta.url));
      res.end(
        await fs.readFile(path.join(assets, url.pathname === "/app.js" ? "app.js" : "app.css"))
      );
      return;
    }
    const cookie = req.headers.cookie
      ?.split(/;\s*/)
      .find((entry) => entry.startsWith(cookieName + "="))
      ?.slice(cookieName.length + 1);
    if (!equal(cookie, token) || req.headers["sec-fetch-site"] === "cross-site")
      throw new HttpError(403, "sessionExpired");
    if (
      req.method !== "GET" &&
      (!equal(req.headers["x-epub-token"], token) || req.headers.origin !== origin.origin)
    )
      throw new HttpError(403, "forbidden");
    if (req.method === "GET" && url.pathname === "/api/jobs") {
      json(res, 200, [...jobs.values()].map(view));
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/jobs") {
      const preset = url.searchParams.get("preset");
      if (
        !["balanced", "lossless", "author"].includes(preset ?? "") ||
        url.searchParams.getAll("preset").length !== 1
      )
        throw new HttpError(400, "unknownPreset");
      const mode = url.searchParams.get("mode") ?? "optimize";
      if (
        !["optimize", "inspect", "validate"].includes(mode) ||
        url.searchParams.getAll("mode").length > 1
      )
        throw new HttpError(400, "unknownMode");
      const option = (name: string) => {
        const values = url.searchParams.getAll(name);
        if (values.length > 1 || (values.length === 1 && values[0] !== "1"))
          throw new HttpError(400, "invalidOption");
        return values.length === 1;
      };
      const imageOption = (name: string) => option(name) && mode === "optimize";
      const choice = <T extends number>(name: string, choices: readonly T[]): T | undefined => {
        const values = url.searchParams.getAll(name);
        if (values.length === 0) return undefined;
        const found = choices.find((value) => String(value) === values[0]);
        // Lossless images are never resized.
        if (values.length > 1 || found === undefined || preset === "lossless")
          throw new HttpError(400, "invalidOption");
        return found;
      };
      const imageSize = choice("size", IMAGE_SIZES);
      const targetSize = choice("target", TARGET_SIZES);
      const images = {
        webp: imageOption("webp"),
        cover: imageOption("cover"),
        png: imageOption("png"),
        imageSize: mode === "optimize" ? imageSize : undefined,
        targetSize: mode === "optimize" ? targetSize : undefined,
      };
      // The CLI refuses these combinations too.
      if (images.webp && preset === "lossless") throw new HttpError(400, "webpLossless");
      if (images.png && preset !== "lossless") throw new HttpError(400, "invalidOption");
      // "keep" adds the book to the current series instead of replacing its results.
      await upload(req, res, preset as Preset, mode as UiMode, images, option("keep"));
      return;
    }
    if (url.pathname === "/api/jobs/download") {
      if (req.method !== "GET") throw new HttpError(405, "methodNotAllowed");
      await sendArchive(res);
      return;
    }
    const image = /^\/api\/jobs\/([a-f0-9-]{36})\/images\/(\d{1,2})\/(before|after)$/.exec(
      url.pathname
    );
    if (image) {
      const job = jobs.get(image[1]!);
      if (!job) throw new HttpError(404, "notFound");
      if (req.method !== "GET") throw new HttpError(405, "methodNotAllowed");
      const pair = job.result?.comparisons?.[Number(image[2])];
      if (job.state !== "success" || job.mode !== "optimize" || !pair)
        throw new HttpError(409, "notAvailable");
      const before = image[3] === "before";
      job.downloads++;
      try {
        await owned(directory, owner);
        await owned(job.directory, job.owner);
        const found = await readArchiveImage(
          path.join(job.directory, before ? "input.epub" : "optimized.epub"),
          before ? pair.before : pair.after
        ).catch(() => undefined);
        if (!found) throw new HttpError(409, "notAvailable");
        res.writeHead(200, { "Content-Type": found.type, "Content-Length": found.bytes.length });
        res.end(found.bytes);
      } finally {
        job.downloads--;
      }
      return;
    }
    const match = /^\/api\/jobs\/([a-f0-9-]{36})\/(download|json|html|cancel|webp)$/.exec(
      url.pathname
    );
    const job = match && jobs.get(match[1]!);
    if (!job) throw new HttpError(404, "notFound");
    const action = match[2];
    if (req.method === "POST" && action === "cancel") {
      if (job.state !== "running") throw new HttpError(409, "cannotCancel");
      job.state = "cancelling";
      try {
        await job.worker?.stop();
        await job.finished;
        if (job.previous) await settleRetry(job);
        // A WebP version may have been completed just before the cancellation.
        else if (job.state === "cancelling") {
          job.state = "cancelled";
          job.stage = "Cancelled";
        }
      } finally {
        busy = false;
      }
      json(res, 200, view(job));
      return;
    }
    if (req.method === "POST" && action === "webp") {
      await retryWithWebp(res, job);
      return;
    }
    if (req.method !== "GET" || action === "cancel" || action === "webp")
      throw new HttpError(405, "methodNotAllowed");
    if (
      action === "download"
        ? job.state !== "success" || job.mode !== "optimize"
        : !job.result?.reports[action as "json" | "html"]
    )
      throw new HttpError(409, "notAvailable");
    const file = action === "download" ? "optimized.epub" : `report.${action}`;
    const stem = job.name.replace(/\.epub$/i, "");
    job.downloads++;
    let input: FileHandle | undefined;
    try {
      const opened = await openFile(job, file);
      input = opened.input;
      res.writeHead(200, {
        "Content-Type":
          action === "download"
            ? "application/epub+zip"
            : action === "json"
              ? "application/json"
              : "text/html; charset=utf-8",
        "Content-Disposition": attachment(
          action === "download"
            ? `${stem}-optimized.epub`
            : `${stem}-${{ inspect: "diagnosis", validate: "validation", optimize: "report" }[job.mode]}.${action}`
        ),
        "Content-Length": opened.size,
      });
      await pipeline(input.createReadStream({ autoClose: false }), res);
    } finally {
      await input?.close();
      job.downloads--;
    }
  };
  const server = http.createServer({ maxHeaderSize: 16 * 1024 }, (req, res) => {
    const request = handle(req, res).catch((error: unknown) => {
      if (res.headersSent || res.destroyed) {
        res.destroy();
        return;
      }
      res.setHeader("Connection", "close");
      json(res, error instanceof HttpError ? error.status : 500, {
        error: error instanceof HttpError ? error.message : uiMessages.en.localError,
        code: error instanceof HttpError ? error.code : "localError",
      });
      res.once("finish", () => {
        if (!req.complete) req.destroy();
      });
    });
    requests.add(request);
    void request.then(
      () => requests.delete(request),
      () => requests.delete(request)
    );
  });
  server.requestTimeout = 120_000;
  server.headersTimeout = 15_000;
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(options.port ?? 8787, options.host ?? "127.0.0.1", resolve);
    });
  } catch (error) {
    await owned(directory, owner);
    await fs.rm(directory, { recursive: true });
    throw error;
  }
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No local listener.");
  let closed: Promise<void> | undefined;
  return {
    url: `http://127.0.0.1:${address.port}`,
    directory,
    close: () =>
      (closed ??= (async () => {
        closing = true;
        const stopped = new Promise<void>((resolve) => server.close(() => resolve()));
        server.closeAllConnections();
        for (const job of jobs.values())
          if (job.worker && ["running", "cancelling"].includes(job.state)) {
            await job.worker.stop();
            await job.finished;
          }
        await Promise.allSettled([...requests]);
        await stopped;
        await owned(directory, owner);
        await fs.rm(directory, { recursive: true });
      })()),
  };
}
