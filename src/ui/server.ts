import http, { type IncomingMessage, type ServerResponse } from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import type { Preset } from "../types.js";
import { sendArchive, sendImage, sendResult } from "./downloads.js";
import {
  checkSession,
  HttpError,
  localAddress,
  sendJson,
  sessionCookie,
  setSecurityHeaders,
} from "./http.js";
import type { FolderHost } from "./host.js";
import { describeJob, JobStore, type Upload } from "./jobs.js";
import { KEPT_VERSIONS, MAX_FOLDER_JOBS, SETTLE_SECONDS } from "./limits.js";
import {
  InvalidOption,
  isInRange,
  PRESETS,
  readOptions,
  readSwitch,
  type NumberRange,
} from "./options.js";
import { resolveAuthorWorkflowConfig } from "../utils/author-workflow-config.js";
import { uiHtml } from "./page.js";
import type { RunSettings } from "./process.js";
import type { runUiWorker, UiMode } from "./worker.js";

const MAX_UPLOAD = 256 * 1024 * 1024;
const MODES: readonly string[] = ["optimize", "inspect", "validate"] satisfies UiMode[];

/** Reads what to do with an uploaded book from the address of the request. */
function readUploadQuery(
  query: URLSearchParams
): Pick<Upload, "preset" | "mode" | "options" | "keep"> {
  const preset = query.get("preset") ?? "";
  if (!PRESETS.some((name) => name === preset) || query.getAll("preset").length !== 1)
    throw new HttpError(400, "unknownPreset");
  const mode = query.get("mode") ?? "optimize";
  if (!MODES.includes(mode) || query.getAll("mode").length > 1)
    throw new HttpError(400, "unknownMode");
  const options = readOptions(query, preset as Preset, mode === "optimize");
  if (options.authorConfig !== undefined)
    try {
      resolveAuthorWorkflowConfig(JSON.parse(options.authorConfig));
    } catch {
      throw new HttpError(400, "authorConfigInvalid");
    }
  return {
    preset: preset as Preset,
    mode: mode as UiMode,
    options,
    keep: readSwitch(query, "keep"),
  };
}

/** The preset and options that a folder applies to all its books. */
function readBookChoices(query: URLSearchParams): Pick<Upload, "preset" | "options"> {
  const { preset, mode, options } = readUploadQuery(query);
  if (mode !== "optimize") throw new HttpError(400, "unknownMode");
  return { preset, options };
}

function readNumber(
  query: URLSearchParams,
  name: string,
  range: NumberRange & { usual: number }
): number {
  const value = Number(query.get(name) ?? range.usual);
  if (!isInRange(range, value)) throw new HttpError(400, "invalidOption");
  return value;
}

/** Reads the name and size of an uploaded book before its content. */
function readUploadHeaders(
  req: IncomingMessage,
  maxUpload: number
): Pick<Upload, "name" | "length"> {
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
  return { name, length: Number(length) || 0 };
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
    /** Given by the desktop application only: a browser must not reach the folders. */
    folders?: FolderHost;
  } & RunSettings = {}
): Promise<{ url: string; directory: string; close: () => Promise<void> }> {
  if (options.host !== undefined && !["127.0.0.1", "0.0.0.0"].includes(options.host))
    throw new Error("Unsupported local UI host.");
  const maxUpload = options.maxUploadBytes ?? MAX_UPLOAD;
  if (!Number.isSafeInteger(maxUpload) || maxUpload <= 0) throw new Error("Invalid upload limit.");
  const store = await JobStore.create({ ...options, maxUpload });
  // Loaded for the desktop application only: browsers and Docker do not need the batch code.
  const folders =
    options.folders &&
    new (await import("./folder.js")).FolderRuns(options.folders, store, options);
  const workFolder =
    options.folders && new (await import("./work-folder.js")).WorkFolder(options.folders, store);
  await workFolder?.restore();
  const token = randomBytes(32).toString("hex");
  const assets =
    options.assetsDirectory ?? fileURLToPath(new URL("../../ui-assets/", import.meta.url));

  /** The page and its files, the only answers given without a session. */
  const sendPage = async (res: ServerResponse, url: URL): Promise<boolean> => {
    if (url.pathname === "/") {
      res.setHeader(
        "Set-Cookie",
        `${sessionCookie(url)}=${token}; HttpOnly; SameSite=Strict; Path=/`
      );
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(uiHtml(token, maxUpload, options.imageConcurrency, folders !== undefined));
      return true;
    }
    const type = { "/app.js": "text/javascript", "/app.css": "text/css" }[url.pathname];
    if (!type) return false;
    res.writeHead(200, { "Content-Type": `${type}; charset=utf-8` });
    res.end(await fs.readFile(path.join(assets, url.pathname.slice(1))));
    return true;
  };

  /** Files can only be kept in a folder that the user chose. */
  const checkKeptFiles = <T extends Pick<Upload, "options">>(choices: T): T => {
    if (choices.options.keepFiles && !store.workFolder) throw new HttpError(400, "invalidOption");
    return choices;
  };

  const upload = async (req: IncomingMessage, res: ServerResponse, query: URLSearchParams) => {
    const choices = checkKeptFiles(readUploadQuery(query));
    store.assertAvailable(choices.keep);
    const book = readUploadHeaders(req, maxUpload);
    const content = req.iterator({ destroyOnReturn: false });
    sendJson(res, 202, describeJob(await store.add({ ...choices, ...book, content })));
  };

  /** Requests about the folder of the desktop application; unknown elsewhere. */
  const handleFolder = async (
    req: IncomingMessage,
    res: ServerResponse,
    url: URL
  ): Promise<void> => {
    if (!folders) throw new HttpError(404, "notFound");
    const action = url.pathname.slice("/api/folder".length);
    if (req.method !== (action ? "POST" : "GET")) throw new HttpError(405, "methodNotAllowed");
    switch (action) {
      case "":
        break;
      case "/input":
      case "/output":
      case "/watch-output":
        await folders.choose(
          action === "/input" ? "input" : action === "/output" ? "output" : "watch"
        );
        break;
      case "/start": {
        const jobs = Number(url.searchParams.get("jobs") ?? 1);
        if (!Number.isInteger(jobs) || jobs < 1 || jobs > MAX_FOLDER_JOBS)
          throw new HttpError(400, "invalidOption");
        const replace = readSwitch(url.searchParams, "replace");
        await folders.start({
          ...checkKeptFiles(readBookChoices(url.searchParams)),
          ...{ jobs, replace },
        });
        break;
      }
      case "/watch": {
        const settle = readNumber(url.searchParams, "settle", SETTLE_SECONDS);
        await folders.watch({ ...checkKeptFiles(readBookChoices(url.searchParams)), settle });
        break;
      }
      case "/versions":
        await folders.findVersions(readNumber(url.searchParams, "keep", KEPT_VERSIONS));
        break;
      case "/versions/remove":
        await folders.removeVersions();
        break;
      case "/unlock":
        await folders.unlock();
        break;
      case "/cancel":
        await folders.cancel();
        break;
      case "/reveal":
        await folders.reveal("output");
        break;
      case "/watch/reveal":
        await folders.reveal("watch", url.searchParams.get("book") ?? undefined);
        break;
      case "/forget":
        folders.forget();
        break;
      default:
        throw new HttpError(404, "notFound");
    }
    sendJson(res, 200, folders.view());
  };

  /** Requests about the working folder of the desktop application; unknown elsewhere. */
  const handleWorkFolder = async (
    req: IncomingMessage,
    res: ServerResponse,
    url: URL
  ): Promise<void> => {
    if (!workFolder) throw new HttpError(404, "notFound");
    const action = url.pathname.slice("/api/work-folder".length);
    if (req.method !== (action ? "POST" : "GET")) throw new HttpError(405, "methodNotAllowed");
    if (action === "/choose") await workFolder.choose();
    else if (action === "/reset") await workFolder.reset();
    else if (action === "/reveal") await workFolder.reveal();
    else if (action) throw new HttpError(404, "notFound");
    sendJson(res, 200, workFolder.view());
  };

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    setSecurityHeaders(res);
    const url = localAddress(req);
    store.assertOpen();
    const reading = req.method === "GET";
    const posting = req.method === "POST";
    if (reading && (await sendPage(res, url))) return;
    checkSession(req, url, token);

    if (url.pathname === "/api/jobs" && reading)
      return sendJson(res, 200, store.all().map(describeJob));
    if (url.pathname === "/api/jobs" && posting) return upload(req, res, url.searchParams);
    if (/^\/api\/folder(\/|$)/.test(url.pathname)) return handleFolder(req, res, url);
    if (/^\/api\/work-folder(\/|$)/.test(url.pathname)) return handleWorkFolder(req, res, url);
    const allow = (allowed: boolean) => {
      if (!allowed) throw new HttpError(405, "methodNotAllowed");
    };
    if (url.pathname === "/api/jobs/download") {
      allow(reading);
      return sendArchive(res, store);
    }
    const [, id, action = "", index, side] =
      /^\/api\/jobs\/([a-f0-9-]{36})\/(?:(download|json|html|cancel|webp)|images\/(\d{1,2})\/(before|after))$/.exec(
        url.pathname
      ) ?? [];
    const job = store.get(id);
    switch (action) {
      case "cancel":
      case "webp":
        allow(posting);
        await (action === "cancel" ? store.cancel(job) : store.retryWithWebp(job));
        return sendJson(res, action === "cancel" ? 200 : 202, describeJob(job));
      case "download":
      case "json":
      case "html":
        allow(reading);
        return sendResult(res, store, job, action);
      default:
        allow(reading);
        return sendImage(res, store, job, Number(index), side as "before" | "after");
    }
  };

  const requests = new Set<Promise<void>>();
  const server = http.createServer({ maxHeaderSize: 16 * 1024 }, (req, res) => {
    const request = handle(req, res).catch((error: unknown) => {
      if (res.headersSent || res.destroyed) {
        res.destroy();
        return;
      }
      const refusal =
        error instanceof HttpError
          ? error
          : error instanceof InvalidOption
            ? new HttpError(400, error.code)
            : new HttpError(500, "localError");
      res.setHeader("Connection", "close");
      sendJson(res, refusal.status, { error: refusal.message, code: refusal.code });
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
    await store.removeAll();
    throw error;
  }
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No local listener.");
  let closed: Promise<void> | undefined;
  return {
    url: `http://127.0.0.1:${address.port}`,
    directory: store.directory,
    close: () =>
      (closed ??= (async () => {
        store.close();
        const stopped = new Promise<void>((resolve) => server.close(() => resolve()));
        server.closeAllConnections();
        workFolder?.close();
        await Promise.all([store.stopAll(), folders?.close()]);
        await Promise.allSettled([...requests]);
        await stopped;
        await store.removeAll();
      })()),
  };
}
