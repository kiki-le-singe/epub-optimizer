import { afterEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { buffer } from "node:stream/consumers";
import unzipper from "unzipper";
import yazl from "yazl";
import { archiveNames } from "./downloads.js";
import { attachment } from "./http.js";
import { startLocalUi } from "./server.js";
import type { UiResult, runUiWorker } from "./worker.js";

const apps: Awaited<ReturnType<typeof startLocalUi>>[] = [];
const roots: string[] = [];
afterEach(async () => {
  for (const app of apps.splice(0)) await app.close().catch(() => undefined);
  for (const dir of roots.splice(0)) await fs.rm(dir, { recursive: true, force: true });
});
async function setup(maxUploadBytes = 1024, maxKeptBytes?: number) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "epub-ui-server-test-"));
  roots.push(root);
  const assetsDirectory = path.join(root, "assets");
  await fs.mkdir(assetsDirectory);
  await fs.writeFile(path.join(assetsDirectory, "app.js"), "export {};");
  await fs.writeFile(path.join(assetsDirectory, "app.css"), ":root { color-scheme: light dark; }");
  let finish!: (value: UiResult) => void;
  let work!: Parameters<typeof runUiWorker>[0];
  const stop = vi.fn(async () => {
    finish({ success: false, error: "cancelled", reports: { json: false, html: false } });
  });
  const worker = vi.fn((options: Parameters<typeof runUiWorker>[0]) => {
    work = options;
    return {
      done: new Promise<UiResult>((resolve) => {
        finish = resolve;
      }),
      stop,
    };
  });
  const app = await startLocalUi({
    port: 0,
    tempParent: root,
    maxUploadBytes,
    maxKeptBytes,
    worker,
    assetsDirectory,
  });
  apps.push(app);
  const home = await fetch(app.url);
  const html = await home.text();
  const cookie = home.headers.get("set-cookie")!.split(";")[0]!;
  const token = /name="epub-token" content="([a-f0-9]+)"/.exec(html)![1]!;
  const headers = { Cookie: cookie, Origin: app.url, "X-Epub-Token": token };
  const request = (url: string, init: RequestInit = {}) =>
    fetch(app.url + url, { ...init, headers: { ...headers, ...init.headers } });
  const series = async () => (await request("/api/jobs")).json();
  const latest = async () => (await series()).at(-1);
  const upload = (name = "book.epub", body = "epub bytes", preset = "balanced", query = "") =>
    request("/api/jobs?preset=" + preset + query, {
      method: "POST",
      headers: { "Content-Type": "application/epub+zip", "X-Epub-Name": encodeURIComponent(name) },
      body,
    });
  const complete = async (success = true) => {
    await fs.writeFile(path.join(work.directory, "optimized.epub"), "validated epub");
    await fs.writeFile(path.join(work.directory, "report.html"), "<p>report</p>");
    await fs.writeFile(path.join(work.directory, "report.json"), "{}");
    finish({
      success,
      summary: success
        ? { inputBytes: 20, outputBytes: 14, reductionPercent: 30, errors: 0, warnings: 0 }
        : undefined,
      error: success ? undefined : "Invalid EPUB",
      reports: { json: true, html: true },
    });
    await vi.waitFor(async () =>
      expect((await latest()).state).toBe(success ? "success" : "failed")
    );
  };
  return {
    app,
    request,
    series,
    latest,
    upload,
    complete,
    worker,
    stop,
    headers,
    work: () => work,
    finish: (value: UiResult) => finish(value),
  };
}
it("serves a self-contained local page with a private session and restrictive browser headers", async () => {
  const { app } = await setup();
  const page = await fetch(app.url);
  expect(page.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
  expect(page.headers.get("set-cookie")).toContain("HttpOnly; SameSite=Strict");
  expect(page.headers.get("cache-control")).toBe("no-store");
  expect(await page.text()).toContain('id="root"');
  expect((await fetch(app.url + "/app.js")).headers.get("content-type")).toContain("javascript");
  expect((await fetch(app.url + "/app.css")).headers.get("content-type")).toContain("text/css");
});
it("rejects rebinding hosts, missing sessions, cross-origin submissions and unknown presets", async () => {
  const { app, request, worker } = await setup();
  const rebinding = await new Promise<number>((resolve, reject) => {
    http
      .get(app.url, { headers: { Host: "attacker.example" } }, (res) => {
        res.resume();
        resolve(res.statusCode!);
      })
      .on("error", reject);
  });
  expect(rebinding).toBe(403);
  expect((await fetch(app.url + "/api/jobs")).status).toBe(403);
  expect(
    (
      await request("/api/jobs?preset=balanced", {
        method: "POST",
        headers: { Origin: "https://attacker.example" },
      })
    ).status
  ).toBe(403);
  expect(
    (
      await request("/api/jobs?preset=balanced", {
        method: "POST",
        headers: { "X-Epub-Token": "é".repeat(64) },
      })
    ).status
  ).toBe(403);
  const unknown = await request("/api/jobs?preset=unknown", { method: "POST" });
  expect(unknown.status).toBe(400);
  expect(await unknown.json()).toEqual({ error: "Unknown preset.", code: "unknownPreset" });
  expect(worker).not.toHaveBeenCalled();
});
it("uses fixed owned paths, exposes progress, runs only one book, and streams validated results", async () => {
  const { latest, upload, request, complete, work, worker } = await setup();
  const response = await upload("<book>.epub", "original bytes", "lossless");
  expect(response.status).toBe(202);
  const job = await response.json();
  expect(job.name).toBe("<book>.epub");
  expect(work().preset).toBe("lossless");
  expect(work().mode).toBe("optimize");
  expect(job.mode).toBe("optimize");
  expect(await fs.readFile(path.join(work().directory, "input.epub"), "utf8")).toBe(
    "original bytes"
  );
  work().onStage("Optimize images");
  expect((await latest()).stage).toBe("Optimize images");
  expect((await upload()).status).toBe(409);
  expect(worker).toHaveBeenCalledOnce();
  expect((await request(`/api/jobs/${job.id}/download`)).status).toBe(409);
  await complete();
  const download = await request(`/api/jobs/${job.id}/download`);
  expect(download.status).toBe(200);
  expect(download.headers.get("content-disposition")).toBe(
    `attachment; filename="<book>-optimized.epub"; filename*=UTF-8''%3Cbook%3E-optimized.epub`
  );
  expect(await download.text()).toBe("validated epub");
  expect((await latest()).stage).toBe("Complete");
  for (const report of ["html", "json"]) {
    const response = await request(`/api/jobs/${job.id}/${report}`);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-disposition")).toContain(
      `filename="<book>-report.${report}"`
    );
    expect(await response.text()).toBe(report === "html" ? "<p>report</p>" : "{}");
  }
  expect((await request("/api/jobs/../../etc/passwd/download")).status).toBe(404);
  const previous = work().directory;
  // A finished response can reach the client just before the server releases the download.
  await vi.waitFor(async () => expect((await upload()).status).toBe(202));
  await expect(fs.stat(previous)).rejects.toMatchObject({ code: "ENOENT" });
});
it("keeps the books of a series downloadable while the next one is processed", async () => {
  const { upload, request, complete, series, work } = await setup();
  const first = await (await upload("a.epub")).json();
  await complete();
  const directory = work().directory;
  await fs.mkdir(path.join(directory, "temp_epub"));
  await fs.writeFile(path.join(directory, "temp_epub", "leftover"), "extracted");
  const second = await (await upload("b.epub", "epub bytes", "balanced", "&keep=1")).json();
  expect((await series()).map((job: { name: string }) => job.name)).toEqual(["a.epub", "b.epub"]);
  expect(work().directory).not.toBe(directory);
  await expect(fs.stat(path.join(directory, "temp_epub"))).rejects.toMatchObject({
    code: "ENOENT",
  });
  const download = await request(`/api/jobs/${first.id}/download`);
  expect(download.status).toBe(200);
  expect(download.headers.get("content-disposition")).toContain('filename="a-optimized.epub"');
  expect(await download.text()).toBe("validated epub");
  expect((await request(`/api/jobs/${second.id}/download`)).status).toBe(409);
  await complete(false);
  expect((await series()).map((job: { state: string }) => job.state)).toEqual([
    "success",
    "failed",
  ]);
  // Without "keep", a new book starts over.
  await vi.waitFor(async () => expect((await upload("c.epub")).status).toBe(202));
  expect((await series()).map((job: { name: string }) => job.name)).toEqual(["c.epub"]);
  expect((await request(`/api/jobs/${first.id}/download`)).status).toBe(404);
  await expect(fs.stat(directory)).rejects.toMatchObject({ code: "ENOENT" });
});
it("limits the number of books in a series and refuses unknown values", async () => {
  const { upload, series, finish } = await setup();
  const refused = await upload("a.epub", "epub bytes", "balanced", "&keep=yes");
  expect((await refused.json()).code).toBe("invalidOption");
  for (let index = 0; index < 20; index++) {
    await vi.waitFor(async () =>
      expect((await upload(`${index}.epub`, "x", "balanced", "&keep=1")).status).toBe(202)
    );
    finish({ success: false, error: "Invalid EPUB", reports: { json: false, html: false } });
  }
  await vi.waitFor(async () => {
    const full = await upload("last.epub", "x", "balanced", "&keep=1");
    expect(full.status).toBe(409);
    expect((await full.json()).code).toBe("seriesFull");
  });
  expect(await series()).toHaveLength(20);
});
it("frees the oldest originals before refusing a book, and keeps every result", async () => {
  // Each finished book holds 10 bytes of original and 32 bytes of results.
  const { upload, request, series, finish, work } = await setup(1024, 80);
  const comparisons = [
    {
      ssim: 0.9,
      operations: ["recompress" as const],
      fallback: false,
      beforeBytes: 2,
      afterBytes: 1,
      before: "OPS/a.png",
      after: "OPS/a.png",
    },
  ];
  const finishBook = async (count: number) => {
    await fs.writeFile(path.join(work().directory, "optimized.epub"), "x".repeat(32));
    finish({ success: true, comparisons, reports: { json: false, html: false } });
    await vi.waitFor(async () => {
      const jobs = await series();
      expect(jobs).toHaveLength(count);
      expect(jobs.at(-1).state).toBe("success");
    });
  };
  const first = await (await upload("a.epub")).json();
  const original = path.join(work().directory, "input.epub");
  await finishBook(1);
  expect((await upload("b.epub", "epub bytes", "balanced", "&keep=1")).status).toBe(202);
  await finishBook(2);
  // 84 bytes are held: the first original goes, its result stays.
  expect((await upload("c.epub", "epub bytes", "balanced", "&keep=1")).status).toBe(202);
  await expect(fs.stat(original)).rejects.toMatchObject({ code: "ENOENT" });
  await finishBook(3);
  expect((await series()).map((job: { comparisons?: unknown[] }) => !!job.comparisons)).toEqual([
    false,
    true,
    true,
  ]);
  expect((await request(`/api/jobs/${first.id}/images/0/before`)).status).toBe(409);
  // Results alone exceed the limit: the next book is refused and nothing is lost.
  const full = await upload("d.epub", "epub bytes", "balanced", "&keep=1");
  expect(full.status).toBe(409);
  expect((await full.json()).code).toBe("seriesFull");
  expect(await series()).toHaveLength(3);
  expect((await request(`/api/jobs/${first.id}/download`)).status).toBe(200);
});
it("reserves room for a large incoming book", async () => {
  const { upload, series, complete, work } = await setup(1024, 80);
  await upload("a.epub");
  const original = path.join(work().directory, "input.epub");
  await complete();
  // The first book holds 39 bytes, 10 of them for its original.
  const large = await upload("large.epub", "x".repeat(50), "balanced", "&keep=1");
  expect((await large.json()).code).toBe("seriesFull");
  // A refusal removes nothing.
  expect(await series()).toHaveLength(1);
  expect((await fs.stat(original)).size).toBe(10);
  // Removing the original is enough for a book of 42 bytes.
  expect((await upload("b.epub", "x".repeat(42), "balanced", "&keep=1")).status).toBe(202);
  await expect(fs.stat(original)).rejects.toMatchObject({ code: "ENOENT" });
});
it("names archive entries safely and never twice the same", () => {
  expect(
    archiveNames(["Été.epub", "a.EPUB", "A.epub", "E\u0301te\u0301.epub", 'C: "x"?.epub'])
  ).toEqual([
    "Été-optimized.epub",
    "a-optimized.epub",
    "A-optimized (2).epub",
    "E\u0301te\u0301-optimized (2).epub",
    "C_ _x__-optimized.epub",
  ]);
});
it("downloads every optimized book of a series as one ZIP", async () => {
  const { upload, request, complete, series, finish, work } = await setup();
  expect((await request("/api/jobs/download")).status).toBe(409);
  const add = async (name: string, content: string | null, query = "") => {
    await vi.waitFor(async () =>
      expect((await upload(name, "epub bytes", "balanced", "&keep=1" + query)).status).toBe(202)
    );
    if (content === null) return complete(false);
    await fs.writeFile(path.join(work().directory, "optimized.epub"), content);
    finish({ success: true, reports: { json: false, html: false } });
    await vi.waitFor(async () => expect((await series()).at(-1).state).toBe("success"));
  };
  await add("Été.epub", "first");
  await add("broken.epub", null);
  await add("analysis.epub", "never sent", "&mode=inspect");
  await add("Été.epub", "second book");
  const response = await request("/api/jobs/download");
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("application/zip");
  expect(response.headers.get("content-disposition")).toContain('filename="optimized-books.zip"');
  const bytes = Buffer.from(await response.arrayBuffer());
  expect(Number(response.headers.get("content-length"))).toBe(bytes.length);
  const { files } = await unzipper.Open.buffer(bytes);
  expect(
    await Promise.all(files.map(async (file) => [file.path, String(await file.buffer())]))
  ).toEqual([
    ["Été-optimized.epub", "first"],
    ["Été-optimized (2).epub", "second book"],
  ]);
  expect((await request("/api/jobs/download", { method: "POST" })).status).toBe(405);
  // The books are released: another series can replace them.
  await vi.waitFor(async () => expect((await upload("next.epub")).status).toBe(202));
});
it("releases the books when an archive download is interrupted", async () => {
  const { request, upload, finish, series, work } = await setup();
  await upload("a.epub");
  await fs.writeFile(path.join(work().directory, "optimized.epub"), Buffer.alloc(32 * 1024 * 1024));
  finish({ success: true, reports: { json: false, html: false } });
  await vi.waitFor(async () => expect((await series()).at(-1).state).toBe("success"));
  const abort = new AbortController();
  expect((await request("/api/jobs/download", { signal: abort.signal })).status).toBe(200);
  // The download is in progress: a new series must wait.
  const refused = await upload("b.epub");
  expect(refused.status).toBe(409);
  expect((await refused.json()).code).toBe("busy");
  abort.abort();
  await vi.waitFor(async () => expect((await upload("b.epub")).status).toBe(202));
});
it("runs a read-only analysis job that exposes a diagnosis but never an EPUB download", async () => {
  const { latest, request, work, worker, finish: finishWork } = await setup();
  const post = (query: string) =>
    request("/api/jobs?" + query, {
      method: "POST",
      headers: { "Content-Type": "application/epub+zip", "X-Epub-Name": "book.epub" },
      body: "epub bytes",
    });
  for (const query of [
    "preset=balanced&mode=repair",
    "preset=balanced&mode=inspect&mode=optimize",
  ]) {
    const refused = await post(query);
    expect(refused.status).toBe(400);
    expect((await refused.json()).code).toBe("unknownMode");
  }
  expect(worker).not.toHaveBeenCalled();

  const job = await (await post("preset=lossless&mode=inspect")).json();
  expect(job).toMatchObject({ mode: "inspect", preset: "lossless", state: "running" });
  expect(work().mode).toBe("inspect");
  const diagnosis = {
    blocked: false,
    codes: ["image-heavy" as const],
    archiveBytes: 10,
    documents: 1,
    missingReferences: 0,
    images: {
      count: 1,
      archivePercent: 80,
      large: 0,
      pngCandidates: 0,
      webp: 0,
      damaged: 0,
      unused: 0,
    },
    accessibility: {
      documents: 1,
      documentsWithoutLanguage: 0,
      images: 1,
      imagesWithoutTextAlternative: 0,
      emptyAlt: 0,
      missingMetadata: [],
      pageBreaks: 0,
    },
  };
  // A leftover output must not become downloadable through an analysis job.
  await fs.writeFile(path.join(work().directory, "optimized.epub"), "not validated");
  await fs.writeFile(path.join(work().directory, "report.json"), '{"analysisComplete":true}');
  finishWork({ success: true, diagnosis, reports: { json: true, html: false } });
  await vi.waitFor(async () =>
    expect(await latest()).toMatchObject({
      state: "success",
      mode: "inspect",
      diagnosis,
    })
  );
  expect((await request(`/api/jobs/${job.id}/download`)).status).toBe(409);
  expect((await request(`/api/jobs/${job.id}/html`)).status).toBe(409);
  const report = await request(`/api/jobs/${job.id}/json`);
  expect(report.headers.get("content-disposition")).toContain('filename="book-diagnosis.json"');
  expect(await report.text()).toBe('{"analysisComplete":true}');
});
it("accepts WebP conversion as an explicit option, except with lossless images", async () => {
  const { request, work, worker } = await setup();
  const post = (query: string) =>
    request("/api/jobs?" + query, {
      method: "POST",
      headers: { "Content-Type": "application/epub+zip", "X-Epub-Name": "book.epub" },
      body: "epub bytes",
    });
  for (const [query, code] of [
    ["preset=balanced&webp=yes", "invalidOption"],
    ["preset=balanced&webp=1&webp=1", "invalidOption"],
    ["preset=lossless&webp=1", "webpLossless"],
    ["preset=lossless&png=yes", "invalidOption"],
    ["preset=balanced&png=1", "invalidOption"],
    ["preset=balanced&size=99", "invalidOption"],
    ["preset=balanced&size=", "invalidOption"],
    ["preset=balanced&size=0&size=1200", "invalidOption"],
    ["preset=lossless&size=1200", "invalidOption"],
    ["preset=balanced&target=26.55", "invalidOption"],
    ["preset=balanced&target=25&target=10", "invalidOption"],
    ["preset=lossless&target=25", "invalidOption"],
    ["preset=balanced&jpg=0", "invalidOption"],
    ["preset=balanced&minutes=1&minutes=2", "invalidOption"],
    ["preset=balanced&mode=inspect&minutes=0", "invalidOption"],
    ["preset=author&author=" + btoa('{"unknown":"x"}').replace(/=+$/, ""), "authorConfigInvalid"],
  ] as const) {
    const refused = await post(query);
    expect(refused.status).toBe(400);
    expect((await refused.json()).code).toBe(code);
  }
  expect(worker).not.toHaveBeenCalled();

  const job = await (await post("preset=author&webp=1")).json();
  expect(job).toMatchObject({ preset: "author", mode: "optimize", webp: true });
  expect(work().webp).toBe(true);
});
it("ignores WebP conversion for an analysis and defaults it to off", async () => {
  const { request, upload, work } = await setup();
  const analysis = await (
    await request("/api/jobs?preset=balanced&mode=inspect&webp=1", {
      method: "POST",
      headers: { "Content-Type": "application/epub+zip", "X-Epub-Name": "book.epub" },
      body: "epub bytes",
    })
  ).json();
  expect(analysis).toMatchObject({ mode: "inspect", webp: false });
  expect(work().webp).toBe(false);
  await request(`/api/jobs/${analysis.id}/cancel`, { method: "POST" });
  const plain = await (await upload()).json();
  expect(plain.webp).toBe(false);
  expect(work().webp).toBe(false);
});
it("passes the chosen image size when optimizing only", async () => {
  const { request, upload, work } = await setup();
  for (const [query, imageSize] of [
    ["&size=1200", 1200],
    ["&size=0", 0],
    ["", undefined],
    ["&size=1200&mode=inspect", undefined],
  ] as const) {
    const job = await (await upload("book.epub", "epub bytes", "balanced", query)).json();
    expect(job.imageSize).toBe(imageSize);
    expect(work().imageSize).toBe(imageSize);
    await request(`/api/jobs/${job.id}/cancel`, { method: "POST" });
  }
});
it("passes the maximum book size when optimizing only", async () => {
  const { request, upload, work } = await setup();
  for (const [query, targetSize] of [
    ["&target=25", 25],
    ["", undefined],
    ["&target=25&mode=inspect", undefined],
  ] as const) {
    const job = await (await upload("book.epub", "epub bytes", "balanced", query)).json();
    expect(job.targetSize).toBe(targetSize);
    expect(work().targetSize).toBe(targetSize);
    await request(`/api/jobs/${job.id}/cancel`, { method: "POST" });
  }
});
describe("WebP retry of a book above its maximum size", () => {
  const reports = { json: true, html: true };
  const summary = (outputBytes: number, webpSuggested?: true) => ({
    inputBytes: 100,
    outputBytes,
    reductionPercent: 100 - outputBytes,
    errors: 0,
    warnings: 0,
    target: { bytes: 10, reached: false, webpSuggested },
  });
  /** A finished book of 50 bytes that WebP images could make lighter. */
  const missed = async (maxKeptBytes?: number) => {
    const ui = await setup(1024, maxKeptBytes);
    const job = await (await ui.upload("a.epub", "epub bytes", "author", "&target=5")).json();
    const end = async (content: string, result: Partial<UiResult> = {}) => {
      const { directory } = ui.work();
      await fs.writeFile(path.join(directory, "optimized.epub"), content);
      await fs.writeFile(path.join(directory, "report.json"), JSON.stringify(content));
      ui.finish({ success: true, reports, ...result });
      await vi.waitFor(async () => expect((await ui.latest()).state).toBe("success"));
    };
    const first = ui.work().directory;
    await end("without WebP", { summary: summary(50, true) });
    const post = (action: string) =>
      ui.request(`/api/jobs/${job.id}/${action}`, { method: "POST" });
    const text = async (name: string) => (await ui.request(`/api/jobs/${job.id}/${name}`)).text();
    return { ...ui, job, end, first, post, text };
  };

  it("replaces the result with a lighter version made from the original book", async () => {
    const { job, latest, post, text, work, worker, request, first, end } = await missed();
    expect(await latest()).toMatchObject({ webp: false, webpRetry: "available" });
    expect((await request(`/api/jobs/${job.id}/webp`)).status).toBe(405);

    const answer = await post("webp");
    expect(answer.status).toBe(202);
    expect(await answer.json()).toMatchObject({
      id: job.id,
      state: "running",
      webp: false,
      webpRetry: "running",
    });
    // Same choices as the first time, with WebP.
    expect(work()).toMatchObject({ preset: "author", targetSize: 5, webp: true });
    expect(work().directory).not.toBe(first);
    expect(await fs.readFile(path.join(work().directory, "input.epub"), "utf8")).toBe("epub bytes");
    // One book at a time, and no half-finished file.
    expect((await post("webp")).status).toBe(409);
    expect((await request(`/api/jobs/${job.id}/download`)).status).toBe(409);
    expect(worker).toHaveBeenCalledTimes(2);

    await end("with WebP", { summary: summary(20) });
    const done = await latest();
    expect(done).toMatchObject({ id: job.id, webp: true, summary: { outputBytes: 20 } });
    expect(done).not.toHaveProperty("webpRetry");
    expect(await text("download")).toBe("with WebP");
    await expect(fs.stat(first)).rejects.toMatchObject({ code: "ENOENT" });
    expect((await post("webp")).status).toBe(409);
  });

  it.each([
    ["as heavy", { summary: summary(50) }, "heavier"],
    ["invalid", { success: false, errorCode: "processingFailed" as const }, "failed"],
  ])("keeps the first result when the new version is %s", async (_name, result, webpRetry) => {
    const { latest, post, text, work, first, end, upload } = await missed();
    await post("webp");
    const second = work().directory;
    await end("with WebP", result);
    expect(await latest()).toMatchObject({ webp: false, webpRetry, summary: { outputBytes: 50 } });
    expect((await latest()).error).toBeUndefined();
    expect(await text("download")).toBe("without WebP");
    expect(await text("json")).toBe('"without WebP"');
    // The original is back for the image comparison, and nothing is left of the retry.
    expect(await fs.readFile(path.join(first, "input.epub"), "utf8")).toBe("epub bytes");
    await expect(fs.stat(second)).rejects.toMatchObject({ code: "ENOENT" });
    expect((await post("webp")).status).toBe(409);
    await vi.waitFor(async () => expect((await upload("next.epub")).status).toBe(202));
  });

  it("brings the first result back when cancelled, and can be started again", async () => {
    const { post, text, stop, work, end, latest, first } = await missed();
    await post("webp");
    const second = work().directory;
    const cancelled = await post("cancel");
    expect(cancelled.status).toBe(200);
    expect(await cancelled.json()).toMatchObject({ state: "success", webpRetry: "available" });
    expect(stop).toHaveBeenCalledOnce();
    expect(await text("download")).toBe("without WebP");
    await expect(fs.stat(second)).rejects.toMatchObject({ code: "ENOENT" });
    expect((await fs.readdir(first)).sort()).toEqual([
      "input.epub",
      "optimized.epub",
      "report.json",
    ]);
    expect((await post("webp")).status).toBe(202);
    await end("with WebP", { summary: summary(20) });
    expect((await latest()).webp).toBe(true);
  });

  it("is not offered once the original was removed, nor without a suggestion", async () => {
    const { upload, series, post, end, job } = await missed(80);
    // 36 bytes are held, and a book of 42 bytes leaves room for 34: the original goes.
    expect((await upload("b.epub", "x".repeat(42), "balanced", "&keep=1")).status).toBe(202);
    await end("b", { summary: summary(50) });
    const [a, b] = await series();
    expect(a).toMatchObject({ id: job.id, state: "success" });
    expect(a).not.toHaveProperty("webpRetry");
    expect(b).not.toHaveProperty("webpRetry");
    expect((await post("webp")).status).toBe(409);
  });

  it("stops with the server and leaves no file", async () => {
    const { app, post, stop } = await missed();
    await post("webp");
    await app.close();
    expect(stop).toHaveBeenCalledOnce();
    await expect(fs.stat(app.directory)).rejects.toMatchObject({ code: "ENOENT" });
  });
});
it("passes PNG recompression with the lossless preset only", async () => {
  const { request, work } = await setup();
  const job = await (
    await request("/api/jobs?preset=lossless&png=1", {
      method: "POST",
      headers: { "Content-Type": "application/epub+zip", "X-Epub-Name": "book.epub" },
      body: "epub bytes",
    })
  ).json();
  expect(job).toMatchObject({ preset: "lossless", png: true, webp: false, cover: false });
  expect(work()).toMatchObject({ preset: "lossless", png: true, webp: false, cover: false });
});
it("never downloads a failed output, but preserves available diagnostic reports", async () => {
  const { upload, request, complete } = await setup();
  const job = await (await upload()).json();
  await complete(false);
  expect((await request(`/api/jobs/${job.id}/download`)).status).toBe(409);
  expect((await request(`/api/jobs/${job.id}/json`)).status).toBe(200);
});
it("rejects empty, unsafe and oversized uploads and frees the processing slot afterwards", async () => {
  const { upload, app, request, worker } = await setup(16);
  expect((await upload("../book.epub")).status).toBe(400);
  expect((await upload("book.txt")).status).toBe(400);
  expect((await upload("book.epub", "")).status).toBe(400);
  expect((await upload("book.epub", "x".repeat(17))).status).toBe(413);
  const status = await new Promise<number>((resolve, reject) => {
    const req = http.request(
      app.url + "/api/jobs?preset=balanced",
      { method: "POST", headers: { ...{}, Cookie: "", Origin: app.url } },
      (res) => {
        res.resume();
        resolve(res.statusCode!);
      }
    );
    req.on("error", reject);
    req.end("chunked");
  });
  expect(status).toBe(403);
  expect(worker).not.toHaveBeenCalled();
  expect((await request("/api/jobs")).status).toBe(200);
  expect((await upload()).status).toBe(202);
});
it("bounds chunked uploads too", async () => {
  const { app, headers, worker, upload } = await setup(16);
  const status = await new Promise<number>((resolve, reject) => {
    const req = http.request(
      app.url + "/api/jobs?preset=balanced",
      {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/epub+zip", "X-Epub-Name": "book.epub" },
      },
      (res) => {
        res.resume();
        resolve(res.statusCode!);
      }
    );
    req.on("error", reject);
    req.write("x".repeat(10));
    req.end("x".repeat(10));
  });
  expect(status).toBe(413);
  expect(worker).not.toHaveBeenCalled();
  expect((await upload()).status).toBe(202);
});
it("cancels workers, hides incomplete results, and cleans owned files on shutdown", async () => {
  const { latest, app, upload, request, stop } = await setup();
  const job = await (await upload()).json();
  expect((await request(`/api/jobs/${job.id}/cancel`, { method: "POST" })).status).toBe(200);
  expect(stop).toHaveBeenCalledOnce();
  expect((await request(`/api/jobs/${job.id}/download`)).status).toBe(409);
  expect(await latest()).toMatchObject({
    state: "cancelled",
    stage: "Cancelled",
  });
  await app.close();
  await expect(fs.stat(app.directory)).rejects.toMatchObject({ code: "ENOENT" });
});
it("refuses to remove an owned root that was replaced with a symlink", async () => {
  const { app } = await setup();
  const original = app.directory + "-original";
  const foreign = await fs.mkdtemp(path.join(os.tmpdir(), "epub-ui-foreign-"));
  roots.push(foreign);
  await fs.writeFile(path.join(foreign, "keep"), "preserve");
  await fs.rename(app.directory, original);
  roots.push(original);
  await fs.symlink(foreign, app.directory);
  await expect(app.close()).rejects.toThrow("replaced");
  expect(await fs.readFile(path.join(foreign, "keep"), "utf8")).toBe("preserve");
});

it("names attachments after the book while keeping the header safe for any title", () => {
  expect(attachment("Les Misérables.epub")).toBe(
    `attachment; filename="Les Mis_rables.epub"; filename*=UTF-8''Les%20Mis%C3%A9rables.epub`
  );
  expect(attachment(`a "quoted"; 100% (draft)'s.epub`)).toBe(
    `attachment; filename="a _quoted__ 100_ (draft)'s.epub"; filename*=UTF-8''a%20%22quoted%22%3B%20100%25%20%28draft%29%27s.epub`
  );
});

it("accepts the cover option for optimization only and runs EPUBCheck-only jobs without downloads", async () => {
  const { latest, request, work, worker, finish: finishWork } = await setup();
  const post = (query: string) =>
    request("/api/jobs?" + query, {
      method: "POST",
      headers: { "Content-Type": "application/epub+zip", "X-Epub-Name": "book.epub" },
      body: "epub bytes",
    });
  for (const query of ["preset=balanced&cover=yes", "preset=balanced&cover=1&cover=1"]) {
    const refused = await post(query);
    expect(refused.status).toBe(400);
    expect((await refused.json()).code).toBe("invalidOption");
  }
  expect(worker).not.toHaveBeenCalled();

  const optimized = await (await post("preset=lossless&cover=1")).json();
  expect(optimized).toMatchObject({ mode: "optimize", cover: true });
  expect(work().cover).toBe(true);
  await request(`/api/jobs/${optimized.id}/cancel`, { method: "POST" });

  const job = await (await post("preset=balanced&mode=validate&cover=1&webp=1")).json();
  expect(job).toMatchObject({ mode: "validate", cover: false, webp: false, state: "running" });
  expect(work()).toMatchObject({ mode: "validate", cover: false, webp: false });
  await fs.writeFile(path.join(work().directory, "optimized.epub"), "not validated");
  await fs.writeFile(path.join(work().directory, "report.json"), '{"mode":"validate-only"}');
  const validation = { fatals: 0, errors: 0, warnings: 1, bytes: 10 };
  finishWork({ success: true, validation, reports: { json: true, html: false } });
  await vi.waitFor(async () =>
    expect(await latest()).toMatchObject({
      state: "success",
      mode: "validate",
      validation,
    })
  );
  expect((await request(`/api/jobs/${job.id}/download`)).status).toBe(409);
  const report = await request(`/api/jobs/${job.id}/json`);
  expect(report.headers.get("content-disposition")).toContain('filename="book-validation.json"');
});

async function writeZip(file: string, entries: Array<[string, Buffer]>): Promise<void> {
  const zip = new yazl.ZipFile();
  for (const [name, content] of entries) zip.addBuffer(content, name);
  zip.end();
  await fs.writeFile(file, await buffer(zip.outputStream as NodeJS.ReadableStream));
}
it("serves before and after previews of changed images without exposing their names", async () => {
  const { latest, app, request, upload, work, finish } = await setup();
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);
  const webp = Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBPVP8 ")]);
  const job = await (await upload()).json();
  expect((await request(`/api/jobs/${job.id}/images/0/before`)).status).toBe(409);
  await writeZip(path.join(work().directory, "input.epub"), [["OPS/<b>cover</b>.png", png]]);
  await writeZip(path.join(work().directory, "optimized.epub"), [["OPS/<b>cover</b>.webp", webp]]);
  const comparison = {
    ssim: 0.93,
    operations: ["to-webp" as const],
    fallback: false,
    beforeBytes: png.length,
    afterBytes: webp.length,
  };
  finish({
    success: true,
    summary: { inputBytes: 20, outputBytes: 14, reductionPercent: 30, errors: 0, warnings: 0 },
    comparisons: [
      { ...comparison, before: "OPS/<b>cover</b>.png", after: "OPS/<b>cover</b>.webp" },
      { ...comparison, before: "OPS/missing.png", after: "OPS/missing.webp" },
    ],
    reports: { json: true, html: true },
  });
  await vi.waitFor(async () => expect((await latest()).state).toBe("success"));
  const view = await (await request("/api/jobs")).text();
  expect(JSON.parse(view)[0].comparisons).toEqual([comparison, comparison]);
  expect(view).not.toContain("OPS/");

  const before = await request(`/api/jobs/${job.id}/images/0/before`);
  expect(before.headers.get("content-type")).toBe("image/png");
  expect(before.headers.get("x-content-type-options")).toBe("nosniff");
  expect(Buffer.from(await before.arrayBuffer())).toEqual(png);
  const after = await request(`/api/jobs/${job.id}/images/0/after`);
  expect(after.headers.get("content-type")).toBe("image/webp");
  expect(Buffer.from(await after.arrayBuffer())).toEqual(webp);

  expect((await request(`/api/jobs/${job.id}/images/1/after`)).status).toBe(409);
  expect((await request(`/api/jobs/${job.id}/images/2/before`)).status).toBe(409);
  expect((await request(`/api/jobs/${job.id}/images/0/before`, { method: "POST" })).status).toBe(
    405
  );
  expect(
    (await request(`/api/jobs/00000000-0000-0000-0000-000000000000/images/0/before`)).status
  ).toBe(404);
  // Without the session cookie, previews stay private.
  expect((await fetch(`${app.url}/api/jobs/${job.id}/images/0/before`)).status).toBe(403);
  expect((await fetch(app.url)).headers.get("content-security-policy")).toContain("img-src 'self'");
});
