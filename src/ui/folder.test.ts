import { afterEach, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { FolderRuns, type FolderHost, type FolderView } from "./folder.js";
import { JobStore } from "./jobs.js";
import { NO_OPTIONS } from "./options.js";
import { startLocalUi } from "./server.js";

const apps: Awaited<ReturnType<typeof startLocalUi>>[] = [];
const roots: string[] = [];
afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
  for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true });
});

/** Stands for the command line: keeps its arguments and follows the names of the books. */
const PIPELINE = `
const fs = require("node:fs"), path = require("node:path");
const args = process.argv.slice(2), after = (flag) => args[args.indexOf(flag) + 1];
const input = after("--batch"), output = after("--output-dir");
fs.mkdirSync(path.join(output, "reports"), { recursive: true });
fs.writeFileSync(path.join(input, "args.json"), JSON.stringify({ args, cwd: process.cwd() }));
let failed = false;
const names = fs.readdirSync(input).filter((name) => /^[^.].*\\.epub$/i.test(name)).sort();
if (names.includes("refused.epub")) {
  process.send({ error: "Java was not found." }, () => process.exit(1));
  return;
}
for (const name of names) {
  const stem = path.basename(name, path.extname(name));
  process.send({ name, state: "running" });
  if (name === "stalled.epub") {
    const working = (kind) =>
      path.join(output, "." + stem + "-optimized." + kind + "-" + require("node:crypto").randomUUID() + ".epub");
    fs.writeFileSync(working("candidate"), "unfinished");
    if (fs.existsSync(path.join(output, stem + "-optimized.epub")))
      fs.renameSync(path.join(output, stem + "-optimized.epub"), working("backup"));
    setInterval(() => {}, 1000);
    return;
  }
  if (name === "bad.epub") {
    failed = true;
    process.send({ name, state: "failed", error: "Not a book" });
    continue;
  }
  fs.writeFileSync(path.join(output, stem + "-optimized.epub"), "new");
  process.send({ name, state: "success", outputPublished: true, sizes: { inputBytes: 4, outputBytes: 3 } });
}
fs.writeFileSync(path.join(output, "batch-report.html"), "report");
process.exitCode = failed ? 1 : 0;
`;

async function setup(names: string[] = []) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "epub-ui-folder-test-")));
  roots.push(root);
  const input = path.join(root, "books");
  const output = path.join(input, "optimized");
  await fs.mkdir(input);
  for (const name of names) await fs.writeFile(path.join(input, name), "book");
  const pipelinePath = path.join(root, "pipeline.cjs");
  // "return" needs a function around the script.
  await fs.writeFile(pipelinePath, `(() => {${PIPELINE}})();`);
  const choose = vi.fn<FolderHost["choose"]>(async () => input);
  const reveal = vi.fn<FolderHost["reveal"]>(async () => {});
  const app = await startLocalUi({
    port: 0,
    tempParent: root,
    folders: { choose, reveal },
    pipelinePath,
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
  return { app, html, input, output, choose, reveal, request, post, view, settled, states, root };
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

it("optimizes a whole folder with the batch command and follows each book", async () => {
  const { html, input, output, choose, reveal, request, post, view, settled, states, app } =
    await setup(["b.epub", "a.EPUB", "bad.epub", "notes.txt", "._a.epub"]);
  expect(html).toContain('<meta name="epub-folders" content="1">');
  expect(await view()).toBeNull();
  expect((await post("output")).status).toBe(404);
  expect((await post(START)).status).toBe(404);
  // Reading needs the session, and acting needs the page itself.
  expect((await fetch(app.url + "/api/folder")).status).toBe(403);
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
  expect(done.books[2]).toMatchObject({ error: "Not a book" });

  const { args, cwd } = JSON.parse(await fs.readFile(path.join(input, "args.json"), "utf8"));
  const after = (flag: string) => args[args.indexOf(flag) + 1];
  expect(after("--batch")).toBe(input);
  expect(after("--output-dir")).toBe(output);
  expect(after("--report-html")).toBe(path.join(output, "batch-report.html"));
  expect([after("--jobs"), after("--jpg-quality"), after("--image-concurrency")]).toEqual([
    "2",
    "80",
    "1",
  ]);
  expect(after("--validation-timeout")).toBe("300000");
  expect(args).toEqual(
    expect.arrayContaining(["--strict", "--accept-adaptations", "--convert-webp"])
  );
  expect(args).toContain("--no-overwrite");
  // Temporary files stay in the private directory of the interface, removed after the run.
  expect(path.dirname(cwd)).toBe(await fs.realpath(app.directory));
  expect(await fs.readdir(app.directory)).toEqual([]);

  expect((await post("reveal")).status).toBe(200);
  expect(reveal).toHaveBeenCalledWith(output);
  expect((await post("forget")).body).toBeNull();
  expect((await post("reveal")).status).toBe(404);
});

it("replaces earlier results only when the user accepts it", async () => {
  const { input, output, post, view, settled } = await setup(["a.epub"]);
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
  const { args } = JSON.parse(await fs.readFile(path.join(input, "args.json"), "utf8"));
  expect(args).not.toContain("--no-overwrite");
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

it("explains a run that could not start, and refuses unusable folders", async () => {
  const { input, output, root, choose, post, settled } = await setup(["refused.epub"]);
  await post("input");
  await post(START);
  expect(await settled()).toMatchObject({
    state: "failed",
    error: "Java was not found.",
    errorCode: "processingFailed",
    replaces: false,
    books: [{ state: "skipped" }],
  });
  const other = path.join(root, "other");
  await fs.mkdir(other);
  const answer = async (kind: string, directory: string | undefined) => {
    choose.mockResolvedValueOnce(directory);
    const { status, body } = await post(kind);
    return status === 200 ? body.output : body.code;
  };
  expect(await answer("input", other)).toBe("folderEmpty");
  await fs.mkdir(path.join(other, "unpacked.epub"));
  expect(await answer("input", other)).toBe("folderEmpty");
  expect(await answer("input", path.join(root, "missing"))).toBe("folderRefused");
  expect(await answer("output", input)).toBe("folderRefused");
  // A cancelled dialog changes nothing.
  expect(await answer("output", undefined)).toBe(output);
  expect(await answer("output", other)).toBe(other);
  await fs.symlink(path.join(input, "refused.epub"), path.join(other, "link.epub"));
  expect(await answer("input", other)).toBe("folderRefused");
  const link = path.join(root, "link");
  await fs.symlink(input, link);
  expect(await answer("input", link)).toBe(output);
});

it("keeps the folder while its run is being prepared", async () => {
  const { input, output, root } = await setup(["a.epub"]);
  const store = await JobStore.create({ tempParent: root, maxUpload: 1024 });
  const runs = new FolderRuns(
    { choose: async () => input, reveal: async () => {} },
    store,
    path.join(root, "pipeline.cjs")
  );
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
  expect(await fs.readdir(running.output)).toEqual(["reports"]);
});
