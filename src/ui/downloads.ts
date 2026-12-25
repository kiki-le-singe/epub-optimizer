import type { ServerResponse } from "node:http";
import type { FileHandle } from "node:fs/promises";
import path from "node:path";
import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import yazl from "yazl";
import { attachment, HttpError } from "./http.js";
import { readArchiveImage } from "./images.js";
import { hasOutput, type Job, type JobStore } from "./jobs.js";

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

/** Streams every optimized book of the series as one ZIP, without writing it to disk. */
export async function sendArchive(res: ServerResponse, store: JobStore): Promise<void> {
  const ready = store.all().filter(hasOutput);
  if (!ready.length) throw new HttpError(409, "notAvailable");
  await store.hold(ready, async () => {
    const inputs: FileHandle[] = [];
    const streams: Readable[] = [];
    try {
      const names = archiveNames(ready.map((job) => job.name));
      const sizes: number[] = [];
      for (const job of ready) {
        const { input, size } = await store.open(job, "optimized.epub");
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
    }
  });
}

/** Sends one image of a comparison; the page only knows its position in the list. */
export async function sendImage(
  res: ServerResponse,
  store: JobStore,
  job: Job,
  index: number,
  side: "before" | "after"
): Promise<void> {
  const pair = job.result?.comparisons?.[index];
  if (!hasOutput(job) || !pair) throw new HttpError(409, "notAvailable");
  await store.hold([job], async () => {
    await store.checkFiles(job);
    const book = side === "before" ? "input.epub" : "optimized.epub";
    const found = await readArchiveImage(path.join(job.directory, book), pair[side]).catch(
      () => undefined
    );
    if (!found) throw new HttpError(409, "notAvailable");
    res.writeHead(200, { "Content-Type": found.type, "Content-Length": found.bytes.length });
    res.end(found.bytes);
  });
}

const REPORT_NAMES = { inspect: "diagnosis", validate: "validation", optimize: "report" } as const;
const REPORT_TYPES = { json: "application/json", html: "text/html; charset=utf-8" } as const;

/** Sends the optimized book, or one of the reports of a job. */
export async function sendResult(
  res: ServerResponse,
  store: JobStore,
  job: Job,
  kind: "download" | "json" | "html"
): Promise<void> {
  if (kind === "download" ? !hasOutput(job) : !job.result?.reports[kind])
    throw new HttpError(409, "notAvailable");
  const stem = job.name.replace(/\.epub$/i, "");
  const [file, name, type] =
    kind === "download"
      ? ["optimized.epub", `${stem}-optimized.epub`, "application/epub+zip"]
      : [`report.${kind}`, `${stem}-${REPORT_NAMES[job.mode]}.${kind}`, REPORT_TYPES[kind]];
  await store.hold([job], async () => {
    const { input, size } = await store.open(job, file);
    try {
      res.writeHead(200, {
        "Content-Type": type,
        "Content-Disposition": attachment(name),
        "Content-Length": size,
      });
      await pipeline(input.createReadStream({ autoClose: false }), res);
    } finally {
      await input.close();
    }
  });
}
