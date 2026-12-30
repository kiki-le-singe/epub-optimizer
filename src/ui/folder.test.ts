import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { FolderRuns } from "./folder.js";
import type { FolderHost } from "./host.js";
import type { RunSettings } from "./process.js";
import type { FolderView } from "./folder-types.js";
import { JobStore } from "./jobs.js";
import { NO_OPTIONS } from "./options.js";
import { startLocalUi } from "./server.js";

const apps: Awaited<ReturnType<typeof startLocalUi>>[] = [];
const roots: string[] = [];
beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(async () => {
  vi.restoreAllMocks();
  for (const app of apps.splice(0)) await app.close();
  for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true });
});

/** Stands for the command line: keeps its arguments and obeys the name or content of the book. */
const PIPELINE = `
const fs = require("node:fs"), path = require("node:path");
const args = process.argv.slice(2), after = (flag) => args[args.indexOf(flag) + 1];
if (args.includes("--storage")) {
  const preview = path.join(__dirname, "preview.json");
  if (fs.existsSync(preview)) fs.copyFileSync(preview, after("--storage-plan"));
  else if (fs.existsSync(path.join(__dirname, "endless"))) setInterval(() => {}, 1000);
  else process.exitCode = 1;
  return;
}
if (args.includes("--apply-storage-plan")) {
  const { directory, candidates } = JSON.parse(fs.readFileSync(after("--apply-storage-plan"), "utf8"));
  if (fs.existsSync(path.join(directory, ".epub-watch.lock"))) process.exitCode = 1;
  else for (const { job } of candidates) fs.rmSync(path.join(directory, job), { recursive: true });
  return;
}
const output = after("-o"), content = fs.readFileSync(after("-i"), "utf8");
// The watcher gives every private copy the same name: the content of the book can decide too.
const stem = content === "book" ? path.basename(after("-i"), path.extname(after("-i"))) : content;
fs.writeFileSync(path.join(__dirname, stem + ".args.json"), JSON.stringify({ args, cwd: process.cwd() }));
const report = (content) => {
  fs.mkdirSync(path.dirname(after("--report-json")), { recursive: true });
  fs.writeFileSync(after("--report-json"), JSON.stringify({ startedAt: new Date().toISOString(), steps: [], ...content }));
};
if (stem === "stalled") {
  const working = (kind) =>
    path.join(path.dirname(output), "." + path.basename(output, ".epub") + "." + kind + "-" + process.env.EPUB_OPTIMIZER_RUN_ID + "-1.epub");
  fs.writeFileSync(working("candidate"), "unfinished");
  if (fs.existsSync(output)) fs.renameSync(output, working("backup"));
  setInterval(() => {}, 1000);
} else if (stem === "bad") {
  report({ success: false, error: "Not a book: " + path.join(process.cwd(), "temp") });
  process.exitCode = 1;
} else if (stem === "crash") process.exitCode = 1;
else {
  fs.writeFileSync(output, "new");
  if (stem === "early") fs.writeFileSync(path.join(path.dirname(output), "late-optimized.epub"), "other");
  report({ success: true, sizes: { inputBytes: 4, outputBytes: 3 } });
}
`;

async function setup(names: string[] = [], settings: RunSettings = {}) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "epub-ui-folder-test-")));
  roots.push(root);
  const input = path.join(root, "books");
  const output = path.join(input, "optimized");
  await fs.mkdir(input);
  for (const name of names) await fs.writeFile(path.join(input, name), "book");
  const pipelinePath = path.join(root, "pipeline.cjs");
  await fs.writeFile(pipelinePath, PIPELINE);
  const choose = vi.fn<FolderHost["choose"]>(async () => input);
  const reveal = vi.fn<FolderHost["reveal"]>(async () => {});
  const app = await startLocalUi({
    port: 0,
    tempParent: root,
    folders: { choose, reveal },
    pipelinePath,
    ...settings,
  });
  apps.push(app);
  const home = await fetch(app.url);
  const html = await home.text();
  const headers = {
    Cookie: home.headers.get("set-cookie")!.split(";")[0]!,
    Origin: app.url,
    "X-Epub-Token": /name="epub-token" content="([a-f0-9]+)"/.exec(html)![1]!,
  };
  const request = (url: string, init: RequestInit = {}) =>
    fetch(app.url + url, { ...init, headers: { ...headers, ...init.headers } });
  const post = async (action: string) => {
    const response = await request("/api/folder/" + action, { method: "POST" });
    return { status: response.status, body: await response.json() };
  };
  const view = async (): Promise<FolderView> => (await request("/api/folder")).json();
  const settled = () =>
    vi.waitFor(
      async () => {
        const folder = await view();
        expect(["success", "failed", "cancelled"]).toContain(folder.state);
        return folder;
      },
      { timeout: 10_000 }
    );
  const states = (folder: FolderView) =>
    Object.fromEntries(folder.books.map((book) => [book.name, book.state]));
  /** What the command line received for a book. */
  const received = async (stem: string): Promise<{ args: string[]; cwd: string }> =>
    JSON.parse(await fs.readFile(path.join(root, stem + ".args.json"), "utf8"));
  return {
    ...{ app, html, input, output, choose, reveal, request, post, view, settled, states, root },
    received,
  };
}
const START = "start?preset=balanced";

it("gives a browser no access to the folders of the computer", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "epub-ui-folder-test-"));
  roots.push(root);
  const app = await startLocalUi({ port: 0, tempParent: root });
  apps.push(app);
  const home = await fetch(app.url);
  const html = await home.text();
  expect(html).not.toContain("epub-folders");
  const headers = {
    Cookie: home.headers.get("set-cookie")!.split(";")[0]!,
    Origin: app.url,
    "X-Epub-Token": /name="epub-token" content="([a-f0-9]+)"/.exec(html)![1]!,
  };
  expect((await fetch(app.url + "/api/folder", { headers })).status).toBe(404);
  for (const action of ["input", "start?preset=balanced", "reveal"])
    expect(
      (await fetch(app.url + "/api/folder/" + action, { method: "POST", headers })).status
    ).toBe(404);
});

it("optimizes a whole folder with the command line and follows each book", async () => {
  const { html, input, output, choose, reveal, request, post, view, settled, states, ...kit } =
    await setup(["b.epub", "a.EPUB", "bad.epub", "notes.txt", "._a.epub"]);
  expect(html).toContain('<meta name="epub-folders" content="1">');
  expect(await view()).toBeNull();
  expect((await post("output")).status).toBe(404);
  expect((await post(START)).status).toBe(404);
  // Reading needs the session, and acting needs the page itself.
  expect((await fetch(kit.app.url + "/api/folder")).status).toBe(403);
  expect((await request("/api/folder/input")).status).toBe(405);

  const chosen = (await post("input")).body as FolderView;
  expect(choose).toHaveBeenCalledWith("input", undefined);
  expect(chosen).toMatchObject({ input, output, replaces: false, state: "ready" });
  expect(chosen.books).toEqual([
    { name: "a.EPUB", bytes: 4, state: "waiting" },
    { name: "b.epub", bytes: 4, state: "waiting" },
    { name: "bad.epub", bytes: 4, state: "waiting" },
  ]);
  for (const wrong of ["jobs=0", "jobs=5", "jobs=x", "mode=inspect", "replace=yes", "size=1"])
    expect((await post(`${START}&${wrong}`)).status, wrong).toBe(400);

  const started = await post(`${START}&jobs=2&jpg=80&minutes=5&webp=1`);
  expect(started.body.state).toBe("running");
  const done = await settled();
  expect(states(done)).toEqual({ "a.EPUB": "success", "b.epub": "success", "bad.epub": "failed" });
  expect(done).toMatchObject({ state: "failed", replaces: true });
  expect(done.errorCode).toBeUndefined();
  expect(done.books[0]).toMatchObject({ outputBytes: 3 });
  // The private directory of the interface means nothing to the user.
  expect(done.books[2]).toMatchObject({ error: "Not a book: temp" });

  const { args, cwd } = await kit.received("a");
  const after = (flag: string) => args[args.indexOf(flag) + 1];
  expect(after("-i")).toBe(path.join(input, "a.EPUB"));
  expect(after("-o")).toBe(path.join(output, "a-optimized.epub"));
  expect(after("--report-html")).toBe(path.join(output, "reports", "a.html"));
  expect([after("--jpg-quality"), after("--image-concurrency")]).toEqual(["80", "1"]);
  expect(after("--validation-timeout")).toBe("300000");
  expect(args).toEqual(
    expect.arrayContaining(["--strict", "--accept-adaptations", "--convert-webp"])
  );
  expect(args).toContain("--no-overwrite");
  // Temporary files stay in the private directory of the interface, removed after the run.
  expect(path.dirname(cwd)).toBe(await fs.realpath(kit.app.directory));
  expect(await fs.readdir(kit.app.directory)).toEqual([]);
  const summary = JSON.parse(await fs.readFile(path.join(output, "batch-report.json"), "utf8"));
  expect(summary).toMatchObject({ total: 3, succeeded: 2, failed: 1 });
  expect((await fs.readdir(output)).sort()).toEqual([
    ...["a-optimized.epub", "b-optimized.epub"],
    ...["batch-report.html", "batch-report.json", "reports"],
  ]);

  expect((await post("reveal")).status).toBe(200);
  expect(reveal).toHaveBeenCalledWith(output);
  expect((await post("forget")).body).toBeNull();
  expect((await post("reveal")).status).toBe(404);
});

it("shares the images processed at the same time between the books of a folder", async () => {
  const ends: Array<Promise<unknown>> = [];
  const kit = await setup(["a.epub", "b.epub"], {
    imageConcurrency: 4,
    onProcess: (ended) => ends.push(ended),
  });
  const images = async () => {
    const { args } = await kit.received("a");
    return args[args.indexOf("--image-concurrency") + 1];
  };
  await kit.post("input");
  for (const [choice, expected] of [
    ["jobs=1", "4"],
    ["jobs=2", "2"],
    ["jobs=3", "1"],
    ["jobs=2&images=6", "6"],
  ]) {
    await kit.post(`${START}&replace=1&${choice}`);
    expect((await kit.settled()).state).toBe("success");
    expect(await images(), choice).toBe(expected);
  }
  // Each process is announced, and its end too: the application keeps the computer awake.
  expect(ends).toHaveLength(8);
  await Promise.all(ends);
});

it("replaces earlier results only when the user accepts it", async () => {
  const { output, post, view, settled, received } = await setup(["a.epub"]);
  await post("input");
  // The file appears after the folder was chosen.
  await fs.mkdir(output);
  await fs.writeFile(path.join(output, "a-optimized.epub"), "old");
  const refused = await post(START);
  expect([refused.status, refused.body.code]).toEqual([409, "folderExisting"]);
  expect(await view()).toMatchObject({ state: "ready", replaces: true });
  expect(await fs.readFile(path.join(output, "a-optimized.epub"), "utf8")).toBe("old");

  expect((await post(START + "&replace=1")).status).toBe(200);
  expect((await settled()).state).toBe("success");
  expect(await fs.readFile(path.join(output, "a-optimized.epub"), "utf8")).toBe("new");
  expect((await received("a")).args).not.toContain("--no-overwrite");
});

it("works on a drive without hard links, still without replacing a file", async () => {
  const { output, post, settled, received } = await setup(["early.epub", "late.epub"]);
  const link = vi
    .spyOn(fs, "link")
    .mockRejectedValue(Object.assign(new Error("ENOTSUP"), { code: "ENOTSUP" }));
  try {
    await post("input");
    await post(START);
    const done = await settled();
    expect(done.books).toMatchObject([
      { state: "success" },
      { state: "failed", error: "Output already exists: late-optimized.epub" },
    ]);
    expect(await fs.readFile(path.join(output, "late-optimized.epub"), "utf8")).toBe("other");
    expect((await received("early")).args).not.toContain("--no-overwrite");
    expect((await fs.readdir(output)).filter((name) => name.startsWith("."))).toEqual([]);
  } finally {
    link.mockRestore();
  }
});

it("stops in the middle of a book, and cleans only what this run left", async () => {
  const { output, request, post, view, settled, states } = await setup([
    "a.epub",
    "stalled.epub",
    "z.epub",
  ]);
  await post("input");
  await fs.mkdir(output);
  await fs.writeFile(path.join(output, "stalled-optimized.epub"), "previous result");
  const other = ".stalled-optimized.candidate-00000000-0000-4000-8000-000000000000.epub";
  await fs.writeFile(path.join(output, other), "another program");
  await post(START + "&replace=1");
  await vi.waitFor(async () => expect((await view()).books[1]!.state).toBe("running"));
  // One thing at a time: neither a book nor another folder.
  const upload = await request("/api/jobs?preset=balanced", {
    method: "POST",
    headers: { "Content-Type": "application/epub+zip", "X-Epub-Name": "book.epub" },
    body: "book",
  });
  expect(upload.status).toBe(409);
  for (const action of ["input", "output", "forget", START + "&replace=1"])
    expect((await post(action)).status, action).toBe(409);

  expect((await post("cancel")).body.state).toBe("cancelled");
  expect(states(await settled())).toEqual({
    "a.epub": "success",
    "stalled.epub": "skipped",
    "z.epub": "skipped",
  });
  expect((await fs.readdir(output)).sort()).toEqual([
    other,
    "a-optimized.epub",
    "reports",
    "stalled-optimized.epub",
  ]);
  expect(await fs.readFile(path.join(output, "stalled-optimized.epub"), "utf8")).toBe(
    "previous result"
  );
  expect((await post("cancel")).status).toBe(409);
  // The interface accepts work again.
  expect((await post(START + "&replace=1")).status).toBe(200);
});

it("explains a book that crashed or a results folder that cannot be written", async () => {
  const { input, output, post, settled } = await setup(["crash.epub"]);
  // A report of an earlier run says nothing about this one.
  const earlier = { startedAt: "2026-01-01T00:00:00.000Z", success: true, steps: [] };
  await fs.mkdir(path.join(output, "reports"), { recursive: true });
  await fs.writeFile(path.join(output, "reports", "crash.json"), JSON.stringify(earlier));
  await post("input");
  await post(START + "&replace=1");
  expect(await settled()).toMatchObject({
    state: "failed",
    books: [{ state: "failed", error: "The book could not be processed." }],
  });
  if (process.getuid?.() === 0) return;
  await fs.rm(output, { recursive: true });
  await fs.chmod(input, 0o500);
  try {
    await post(START);
    expect(await settled()).toMatchObject({
      state: "failed",
      errorCode: "processingFailed",
      error: expect.stringContaining("EACCES"),
      replaces: false,
      books: [{ state: "skipped" }],
    });
  } finally {
    await fs.chmod(input, 0o700);
  }
});

it("refuses unusable folders", async () => {
  const { input, output, root, choose, post } = await setup(["a.epub"]);
  await post("input");
  const other = path.join(root, "other");
  await fs.mkdir(other);
  const answer = async (kind: string, directory: string | undefined) => {
    choose.mockResolvedValueOnce(directory);
    const { status, body } = await post(kind);
    return status === 200 ? body.output : body.code;
  };
  // An empty folder can be watched, but there is nothing to optimize now.
  await fs.mkdir(path.join(other, "unpacked.epub"));
  expect(await answer("input", other)).toBe(path.join(other, "optimized"));
  expect((await post(START)).body.code).toBe("folderEmpty");
  expect(await answer("input", input)).toBe(output);
  expect(await answer("input", path.join(root, "missing"))).toBe("folderRefused");
  expect(await answer("output", input)).toBe("folderRefused");
  // A cancelled dialog changes nothing.
  expect(await answer("output", undefined)).toBe(output);
  expect(await answer("output", other)).toBe(other);
  await fs.symlink(path.join(input, "a.epub"), path.join(other, "link.epub"));
  expect(await answer("input", other)).toBe(path.join(other, "optimized"));
  expect((await post(START)).body.code).toBe("folderRefused");
  const link = path.join(root, "link");
  await fs.symlink(input, link);
  expect(await answer("input", link)).toBe(output);
});

it("applies the time limit to each book, without stopping the others", async () => {
  const { input, output, root } = await setup(["a.epub", "stalled.epub", "z.epub"]);
  const store = await JobStore.create({ tempParent: root, maxUpload: 1024 });
  const runs = new FolderRuns({ choose: async () => input, reveal: async () => {} }, store, {
    pipelinePath: path.join(root, "pipeline.cjs"),
  });
  await runs.choose("input");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const until = async (condition: () => boolean | Promise<boolean>) => {
    while (!(await condition())) await new Promise((resolve) => setImmediate(resolve));
  };
  try {
    const options = { ...NO_OPTIONS, minutes: 2 };
    await runs.start({ preset: "balanced", options, jobs: 1, replace: false });
    await until(async () =>
      (await fs.readdir(output).catch(() => [])).some((name) => name.startsWith(".stalled"))
    );
    vi.advanceTimersByTime(119_000);
    expect(runs.view()!.books[1]!.state).toBe("running");
    vi.advanceTimersByTime(1000);
    await until(() => runs.view()!.state !== "running");
  } finally {
    vi.useRealTimers();
  }
  expect(runs.view()!.books).toMatchObject([
    { name: "a.epub", state: "success" },
    { name: "stalled.epub", state: "failed", errorCode: "timeout" },
    { name: "z.epub", state: "success" },
  ]);
  expect((await fs.readdir(output)).filter((name) => /^\.|stalled/.test(name))).toEqual([]);
  await store.removeAll();
});

it("applies the time limit to a watched book too", async () => {
  const { input, root } = await setup();
  await fs.writeFile(path.join(input, "slow.epub"), "stalled");
  const store = await JobStore.create({ tempParent: root, maxUpload: 1024 });
  const runs = new FolderRuns({ choose: async () => input, reveal: async () => {} }, store, {
    pipelinePath: path.join(root, "pipeline.cjs"),
  });
  await runs.choose("input");
  // Only the limit of the process: the watcher keeps its own clock.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const until = async (condition: () => boolean | Promise<boolean>) => {
    while (!(await condition())) await new Promise((resolve) => setImmediate(resolve));
  };
  const results = path.join(root, "books-optimized");
  try {
    const options = { ...NO_OPTIONS, minutes: 2 };
    await runs.watch({ preset: "balanced", options, settle: 1 });
    await until(() => hasStalled(results));
    vi.advanceTimersByTime(120_000);
    await until(() => runs.view()!.watch!.books[0]!.state !== "running");
  } finally {
    vi.useRealTimers();
  }
  expect(runs.view()!.watch!.books).toMatchObject([
    { name: "slow.epub", state: "failed", errorCode: "timeout" },
  ]);
  await runs.close();
  await store.removeAll();
}, 20_000);

it("keeps the folder while its run is being prepared", async () => {
  const { input, output, root } = await setup(["a.epub"]);
  const store = await JobStore.create({ tempParent: root, maxUpload: 1024 });
  const runs = new FolderRuns({ choose: async () => input, reveal: async () => {} }, store, {
    pipelinePath: path.join(root, "pipeline.cjs"),
  });
  await runs.choose("input");
  const choices = { preset: "balanced", options: NO_OPTIONS, jobs: 1, replace: false } as const;
  const started = runs.start(choices);
  // Without this refusal, nobody could follow or stop the books any more.
  expect(() => runs.forget()).toThrow();
  await expect(runs.choose("output")).rejects.toThrow();
  await expect(runs.start(choices)).rejects.toThrow();
  await started;
  await vi.waitFor(() => expect(runs.view()!.state).toBe("success"), { timeout: 10_000 });
  expect(await fs.readdir(output)).toContain("a-optimized.epub");
  await runs.close();
  await store.removeAll();
});

it("closes while a dialog is open, and during a run", async () => {
  const waiting = await setup(["a.epub"]);
  waiting.choose.mockReturnValueOnce(new Promise(() => {}));
  const answer = waiting.post("input").catch(() => "closed");
  await vi.waitFor(() => expect(waiting.choose).toHaveBeenCalled());
  expect((await waiting.post("input")).status).toBe(409);
  await waiting.app.close();
  expect(await answer).toBe("closed");

  const running = await setup(["stalled.epub"]);
  await running.post("input");
  await running.post(START);
  await vi.waitFor(async () => expect((await running.view()).books[0]!.state).toBe("running"));
  await running.app.close();
  expect(await fs.readdir(running.output)).toEqual([]);
});

/** A stalled book has started once its unfinished file exists beside its result. */
const hasStalled = async (results: string): Promise<boolean> =>
  (await fs.readdir(results, { recursive: true }).catch(() => [])).some((name) =>
    path.basename(name).startsWith(".optimized.candidate")
  );
/** Reads the page's view until the watch or the cleanup reaches a state. */
const reaches = (
  view: () => Promise<FolderView>,
  task: "watch" | "storage",
  state: string,
  books = 0
) =>
  vi.waitFor(
    async () => {
      const folder = await view();
      expect(folder[task]?.state).toBe(state);
      expect(
        folder[task]!.books.filter((book) => !("state" in book && book.state === "running"))
      ).toHaveLength(books);
      return folder[task]!;
    },
    { timeout: 15_000, interval: 50 }
  );
const WATCH = "watch?preset=balanced&settle=1&jpg=80";

it("watches a folder, even empty, and shows the results of each book", async () => {
  const { root, input, output, post, view, received, reveal, choose, request } = await setup();
  const results = path.join(root, "books-optimized");
  expect((await post("input")).body).toMatchObject({ books: [], watchOutput: results });
  expect((await post(START)).body.code).toBe("folderEmpty");
  for (const wrong of ["settle=0", "settle=3601", "settle=1.5", "settle=x", "mode=inspect"])
    expect((await post("watch?preset=balanced&" + wrong)).status, wrong).toBe(400);
  // The watcher refuses results inside the watched folder.
  await fs.mkdir(output);
  for (const refused of [input, output, root]) {
    choose.mockResolvedValueOnce(refused);
    expect((await post("watch-output")).body.code, refused).toBe("watchOutputRefused");
  }

  expect((await post(WATCH)).body.watch).toEqual({ state: "running", books: [], total: 0 });
  // One task at a time.
  for (const action of ["input", "watch-output", "forget", "versions", "unlock", WATCH])
    expect((await post(action)).status, action).toBe(409);
  for (const name of ["._a.epub", "a.epub"]) await fs.writeFile(path.join(input, name), "book");
  await reaches(view, "watch", "running", 1);
  await fs.writeFile(path.join(input, "bad.epub"), "bad");
  // The latest book comes first.
  const watch = await reaches(view, "watch", "running", 2);
  expect(watch).toMatchObject({
    total: 2,
    books: [
      { name: "bad.epub", state: "failed", error: "Not a book: temp" },
      { name: "a.epub", bytes: 4, state: "success", outputBytes: 3 },
    ],
  });
  expect(JSON.stringify(watch)).not.toContain(root);
  const { args } = await received("input");
  expect(args).toEqual(expect.arrayContaining(["--strict", "--jpg-quality", "80"]));

  const bookDirectory = path.dirname(args[args.indexOf("-o") + 1]!);
  expect(path.dirname(bookDirectory)).toBe(results);
  expect((await post("watch/reveal")).status).toBe(200);
  expect(reveal).toHaveBeenLastCalledWith(results);
  expect((await post("watch/reveal?book=" + encodeURIComponent("a.epub"))).status).toBe(200);
  expect(path.basename(reveal.mock.lastCall![0])).toMatch(/^a-[a-f0-9]{16}-/);
  expect((await post("watch/reveal?book=../a.epub")).status).toBe(404);
  expect((await request("/api/folder/watch/reveal")).status).toBe(405);

  expect((await post("cancel")).body.watch.state).toBe("stopped");
  expect(await fs.readdir(results)).not.toContain(".epub-watch.lock");
  // The next watch recognizes a finished book, and tries a failed one again, in any order.
  await post(WATCH);
  const { books } = await reaches(view, "watch", "running", 2);
  expect(Object.fromEntries(books.map(({ name, state }) => [name, state]))).toEqual({
    "a.epub": "known",
    "bad.epub": "failed",
  });
}, 30_000);

it("stops a watch in the middle of a book, which starts again next time", async () => {
  const { root, input, app, post, view } = await setup(["a.epub"]);
  const pipeline = path.join(root, "pipeline.cjs");
  const stub = await fs.readFile(pipeline, "utf8");
  await fs.writeFile(pipeline, stub.replace('stem === "stalled"', "true"));
  await post("input");
  await post(WATCH);
  const results = path.join(root, "books-optimized");
  await vi.waitFor(async () => expect(await hasStalled(results)).toBe(true), { timeout: 10_000 });
  expect((await view()).watch!.books[0]).toMatchObject({ name: "a.epub", state: "running" });
  expect((await post("cancel")).body.watch).toEqual({ state: "stopped", books: [], total: 0 });
  expect((await fs.readdir(results)).filter((name) => name.startsWith("a-"))).toEqual([]);

  await fs.writeFile(pipeline, stub);
  await post(WATCH);
  await reaches(view, "watch", "running", 1);
  // Closing the application frees the folder.
  await app.close();
  expect(await fs.readdir(results)).not.toContain(".epub-watch.lock");
  expect(await fs.readdir(input)).toEqual(["a.epub"]);
}, 30_000);

it("watches a folder that cannot be optimized once", async () => {
  // Only "Optimize once" writes to this place.
  const { input, output, post, view } = await setup(["a.epub"]);
  await fs.writeFile(output, "a file of the user");
  await fs.symlink(path.join(input, "a.epub"), path.join(input, "link.epub"));
  expect((await post("input")).body.books).toEqual([
    { name: "a.epub", bytes: 4, state: "waiting" },
  ]);
  expect((await post(START)).body.code).toBe("folderRefused");
  await post(WATCH);
  const { books } = await reaches(view, "watch", "running", 1);
  expect(books).toMatchObject([{ name: "a.epub", state: "success" }]);
  expect(await fs.readFile(output, "utf8")).toBe("a file of the user");
}, 30_000);

it("frees a folder left by a killed watcher, never one in use", async () => {
  const { root, post, view } = await setup();
  await post("input");
  expect((await post("unlock")).status).toBe(404);
  const results = path.join(root, "books-optimized");
  const lock = path.join(results, ".epub-watch.lock");
  await fs.mkdir(results);
  const other = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  onTestFinished(() => void other.kill());
  await fs.writeFile(lock, JSON.stringify({ pid: other.pid }));
  await post(WATCH);
  expect(await reaches(view, "watch", "failed")).toMatchObject({
    locked: true,
    errorCode: "watchLocked",
  });
  expect((await post("unlock")).body.code).toBe("watchInUse");
  expect(await fs.readFile(lock, "utf8")).toContain(String(other.pid));

  await fs.writeFile(lock, "");
  const freed = await post("unlock");
  expect([freed.status, freed.body.watch]).toEqual([200, undefined]);
  await expect(fs.access(lock)).rejects.toThrow();
  await post(WATCH);
  await reaches(view, "watch", "running");
  // The books folder goes away, like an unplugged drive.
  await fs.rm(path.join(root, "books"), { recursive: true });
  expect(await reaches(view, "watch", "failed")).toMatchObject({
    locked: false,
    errorCode: "watchFailed",
    error: expect.stringContaining("ENOENT"),
  });
}, 30_000);

it("shows the old versions before it deletes them", async () => {
  const { root, app, post, view } = await setup(["a.epub"]);
  await post("input");
  const results = path.join(root, "books-optimized");
  // Nothing was ever watched.
  expect((await post("versions?keep=1")).body.storage).toMatchObject({
    state: "ready",
    versions: 0,
  });
  for (const keep of ["0", "1.5", "1001", "x"])
    expect((await post("versions?keep=" + keep)).status, keep).toBe(400);
  expect((await post("versions/remove")).body.code).toBe("storageStale");

  await fs.mkdir(results);
  expect((await post("versions?keep=1")).body.storage.state).toBe("searching");
  expect(await reaches(view, "storage", "failed")).toMatchObject({ errorCode: "storageFailed" });
  const jobs = ["one", "two", "three"];
  for (const job of jobs) await fs.mkdir(path.join(results, job));
  const books = { one: "/private/a.epub", two: "/private/a.epub", three: "/other/a.epub" };
  const candidates = Object.entries(books).map(([job, input], bytes) => ({ job, input, bytes }));
  const plan = {
    directory: results,
    candidates,
    candidateBytes: 3,
    protected: [{ name: "notes" }, { name: ".hidden" }],
  };
  await fs.writeFile(path.join(root, "preview.json"), JSON.stringify(plan));
  const search = async () => {
    await post("versions?keep=1");
    return reaches(view, "storage", "ready", 2);
  };
  const found = await search();
  expect(found).toMatchObject({ keep: 1, versions: 3, bytes: 3, untouched: 1 });
  // Books with the same name in two folders stay apart, without showing where they are.
  expect(found.books).toEqual([
    { name: "a.epub", versions: 1, bytes: 2 },
    { name: "a.epub", versions: 2, bytes: 1 },
  ]);
  expect((await fs.readdir(results)).sort()).toEqual([...jobs].sort());

  const lock = path.join(results, ".epub-watch.lock");
  await fs.writeFile(lock, "");
  await post("versions/remove");
  expect(await reaches(view, "storage", "failed", 2)).toMatchObject({
    locked: true,
    errorCode: "watchLocked",
  });
  expect((await post("unlock")).body.storage).toBeUndefined();

  await search();
  expect((await post("versions/remove")).body.storage.state).toBe("removing");
  // A removal always goes to its end.
  expect((await post("cancel")).status).toBe(409);
  expect(await reaches(view, "storage", "ready")).toMatchObject({
    versions: 0,
    removed: { versions: 3, bytes: 3 },
  });
  expect(await fs.readdir(results)).toEqual([]);
  expect(await fs.readdir(app.directory)).toEqual([]);

  // A long search can be stopped.
  await fs.rm(path.join(root, "preview.json"));
  await fs.writeFile(path.join(root, "endless"), "");
  await post("versions");
  expect((await post("cancel")).body.storage).toMatchObject({
    state: "failed",
    errorCode: "cancelled",
  });
}, 30_000);
