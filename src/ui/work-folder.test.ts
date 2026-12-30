import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { FolderHost } from "./host.js";
import { startLocalUi } from "./server.js";
import type { runUiWorker } from "./worker.js";

const apps: Awaited<ReturnType<typeof startLocalUi>>[] = [];
let root: string;
beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "epub-work-folder-test-")));
});
afterEach(async () => {
  vi.restoreAllMocks();
  for (const app of apps.splice(0)) await app.close();
  await fs.rm(root, { recursive: true, force: true });
});

/** Stands for the command line: writes where it ran and what it received. */
const PIPELINE = `
const fs = require("node:fs"), path = require("node:path");
const args = process.argv.slice(2), after = (flag) => args[args.indexOf(flag) + 1];
fs.appendFileSync(path.join(__dirname, "runs.jsonl"), JSON.stringify({ args, cwd: process.cwd() }) + "\\n");
fs.writeFileSync(after("-o"), "new");
fs.mkdirSync(path.dirname(after("--report-json")), { recursive: true });
fs.writeFileSync(after("--report-json"), JSON.stringify({ startedAt: new Date().toISOString(), steps: [], success: true, sizes: { inputBytes: 4, outputBytes: 3 } }));
`;

async function setup(host?: Partial<FolderHost>) {
  const usual = path.join(root, "usual");
  await fs.mkdir(usual);
  const pipelinePath = path.join(root, "pipeline.cjs");
  await fs.writeFile(pipelinePath, PIPELINE);
  const worker = vi.fn<typeof runUiWorker>(({ directory }) => ({
    done: fs.writeFile(path.join(directory, "optimized.epub"), "light").then(() => ({
      success: true,
      reports: { json: false, html: false },
    })),
    stop: async () => {},
  }));
  const choose = vi.fn<FolderHost["choose"]>(async () => undefined);
  const reveal = vi.fn<FolderHost["reveal"]>(async () => {});
  const saveWorkFolder = vi.fn<NonNullable<FolderHost["saveWorkFolder"]>>(async () => {});
  const folders = host && { choose, reveal, saveWorkFolder, ...host };
  const app = await startLocalUi({ port: 0, tempParent: usual, pipelinePath, worker, folders });
  apps.push(app);
  const home = await fetch(app.url);
  const headers = {
    Cookie: home.headers.get("set-cookie")!.split(";")[0]!,
    Origin: app.url,
    "X-Epub-Token": /name="epub-token" content="([a-f0-9]+)"/.exec(await home.text())![1]!,
  };
  const request = async (url: string, init: RequestInit = {}) => {
    const response = await fetch(app.url + url, {
      ...init,
      headers: { ...headers, ...init.headers },
    });
    const text = await response.text();
    return { status: response.status, body: text.startsWith("{") ? JSON.parse(text) : text };
  };
  const post = (url: string) => request(url, { method: "POST" });
  const work = (action: string) => post("/api/work-folder/" + action);
  /** Processes a book, then waits for its result. */
  const upload = async (name = "Book.epub", query = "") => {
    const answer = await request("/api/jobs?preset=balanced" + query, {
      method: "POST",
      headers: {
        "Content-Type": "application/epub+zip",
        "X-Epub-Name": encodeURIComponent(name),
      },
      body: "book",
    });
    if (answer.status === 202)
      await vi.waitFor(async () => {
        const jobs = JSON.parse((await request("/api/jobs")).body);
        expect(jobs.at(-1).state).toBe("success");
      });
    return answer;
  };
  const made = async (name: string): Promise<string> => {
    const directory = path.join(root, name);
    await fs.mkdir(directory);
    return directory;
  };
  return {
    ...{ app, usual, worker, choose, reveal, saveWorkFolder, request, post, work, upload, made },
  };
}

it("gives a browser neither the working folder nor its files", async () => {
  const { request, work, upload, worker } = await setup();
  expect((await request("/api/work-folder")).status).toBe(404);
  for (const action of ["choose", "reset", "reveal"]) expect((await work(action)).status).toBe(404);
  expect((await upload("Book.epub", "&keepFiles=1")).status).toBe(400);
  expect(worker).not.toHaveBeenCalled();
});

it("processes the next books in the chosen folder, and keeps the earlier results", async () => {
  const kit = await setup({});
  const { app, choose, work, upload, request, worker } = kit;
  const drive = await kit.made("Drive");
  await fs.writeFile(path.join(drive, "photo.jpg"), "mine");
  expect((await request("/api/work-folder")).body).toEqual({});
  expect((await work("choose")).body).toEqual({});
  expect((await work("reveal")).status).toBe(404);
  expect((await upload("First.epub", "&keepFiles=1")).status).toBe(400);
  const first = (await upload("First.epub")).body.id;

  choose.mockResolvedValue(drive);
  expect((await work("choose")).body).toEqual({ path: drive });
  expect(choose).toHaveBeenLastCalledWith("work", undefined);
  expect(kit.saveWorkFolder).toHaveBeenLastCalledWith(drive);
  await work("reveal");
  expect(kit.reveal).toHaveBeenCalledWith(drive);
  const second = (await upload("Second.epub", "&keep=1")).body.id;
  const places = worker.mock.calls.map(([{ directory }]) => path.dirname(directory));
  expect(places[0]).toBe(await fs.realpath(app.directory));
  expect(path.dirname(places[1]!)).toBe(drive);
  expect(worker.mock.lastCall![0].keptDirectory).toBeUndefined();
  for (const id of [first, second])
    expect((await request(`/api/jobs/${id}/download`)).body).toBe("light");

  // The books already there keep their place until the next series.
  expect((await work("reset")).body).toEqual({});
  expect(kit.saveWorkFolder).toHaveBeenLastCalledWith(undefined);
  expect((await request(`/api/jobs/${second}/download`)).body).toBe("light");
  // The server notices the end of a download a moment after the client.
  await vi.waitFor(async () => expect((await upload("Third.epub")).status).toBe(202));
  expect(path.dirname(worker.mock.lastCall![0].directory)).toBe(places[0]);
  await app.close();
  expect(await fs.readdir(drive)).toEqual(["photo.jpg"]);
  expect(await fs.readdir(kit.usual)).toEqual([]);
});

it("leaves a chosen folder clean as soon as another one replaces it", async () => {
  const kit = await setup({});
  const [one, two] = [await kit.made("One"), await kit.made("Two")];
  for (const folder of [one, two]) {
    kit.choose.mockResolvedValue(folder);
    await kit.work("choose");
  }
  expect(await fs.readdir(one)).toEqual([]);
  expect(await fs.readdir(two)).toHaveLength(1);
});

it("keeps the files of a book in the chosen folder, under a name that every system accepts", async () => {
  const kit = await setup({});
  const drive = await kit.made("Drive");
  kit.choose.mockResolvedValue(drive);
  await kit.work("choose");
  const kept = async (name: string) => {
    await kit.upload(name, "&keepFiles=1");
    const directory = kit.worker.mock.lastCall![0].keptDirectory!;
    expect(path.dirname(directory)).toBe(drive);
    return path.basename(directory);
  };
  expect(await kept("Été : <1> ?.epub")).toMatch(/^Été _ _1_ _-files-[0-9a-f]{8}$/);
  expect(await kept("..hidden.epub")).toMatch(/^_hidden-files-/);
  expect(await kept("x".repeat(200) + ".epub")).toHaveLength(80 + "-files-12345678".length);
});

it("refuses a folder where nothing can be written, and stays where it was", async () => {
  const kit = await setup({});
  kit.choose.mockResolvedValue(path.join(root, "missing"));
  const { status, body } = await kit.work("choose");
  expect([status, body.code]).toEqual([400, "workFolderRefused"]);
  expect(kit.saveWorkFolder).not.toHaveBeenCalled();
  expect((await kit.request("/api/work-folder")).body).toEqual({});
  expect((await kit.upload()).status).toBe(202);
});

it("uses the folder of the last visit again, or says that it is missing", async () => {
  const drive = path.join(root, "Drive");
  const kit = await setup({ workFolder: drive });
  expect((await kit.request("/api/work-folder")).body).toEqual({ lost: drive });
  // The drive may come back: the choice is not forgotten.
  expect(kit.saveWorkFolder).not.toHaveBeenCalled();
  expect((await kit.upload()).status).toBe(202);
  expect((await kit.work("reset")).body).toEqual({});
  await kit.app.close();

  await fs.rm(kit.usual, { recursive: true });
  await fs.mkdir(drive);
  const next = await setup({ workFolder: drive });
  expect((await next.request("/api/work-folder")).body).toEqual({ path: drive });
});

it.each([false, true])(
  "says when the drive is gone, and works again (replaced: %s)",
  async (replaced) => {
    const kit = await setup({ reveal: vi.fn(async () => Promise.reject(new Error("gone"))) });
    const drive = await kit.made("Drive");
    kit.choose.mockResolvedValue(drive);
    await kit.work("choose");
    await kit.upload("Lost.epub");
    const lost = path.dirname(kit.worker.mock.lastCall![0].directory);
    // Made before the other one goes away: Linux gives the number of a removed folder to the next one.
    const another = await kit.made("Another");
    await fs.rm(drive, { recursive: true });
    // Another folder with the same name is not ours: nothing there may be removed.
    if (replaced) {
      await fs.mkdir(drive);
      await fs.rename(another, lost);
    }
    for (const answer of [await kit.upload("Next.epub", "&keep=1"), await kit.work("reveal")])
      expect([answer.status, answer.body.code]).toEqual([409, "workFolderLost"]);
    await kit.work("reset");
    expect((await kit.upload("Next.epub")).status).toBe(202);
    await kit.app.close();
    expect(await fs.readdir(kit.usual)).toEqual([]);
    expect(
      await fs.stat(lost).then(
        () => true,
        () => false
      )
    ).toBe(replaced);
  }
);

it("starts nothing while the dialog is open, which does not hold a server that closes", async () => {
  const kit = await setup({});
  kit.choose.mockReturnValue(new Promise(() => {}));
  const asking = kit.work("choose").catch(() => undefined);
  await vi.waitFor(() => expect(kit.choose).toHaveBeenCalled());
  expect((await kit.upload()).status).toBe(409);
  expect((await kit.work("reset")).status).toBe(409);
  await kit.app.close();
  await asking;
});

it("applies the working folder to whole folders and watched folders", async () => {
  const kit = await setup({});
  const drive = await kit.made("Drive");
  const input = await kit.made("Books");
  await fs.writeFile(path.join(input, "Tome 1.epub"), "book");
  kit.choose.mockImplementation(async (kind) => (kind === "work" ? drive : input));
  const start = "/api/folder/start?preset=balanced";
  await kit.post("/api/folder/input");
  expect((await kit.post(start + "&keepFiles=1")).status).toBe(400);
  await kit.work("choose");
  const runs = async (count: number): Promise<Array<{ args: string[]; cwd: string }>> => {
    const lines = await vi.waitFor(
      async () => {
        const text = await fs.readFile(path.join(root, "runs.jsonl"), "utf8");
        expect(text.trim().split("\n")).toHaveLength(count);
        return text.trim().split("\n");
      },
      { timeout: 10_000 }
    );
    return lines.map((line) => JSON.parse(line));
  };
  const idle = (state: "state" | "watch", expected: string) =>
    vi.waitFor(async () => {
      const { body } = await kit.request("/api/folder");
      expect(state === "watch" ? body.watch.state : body.state).toBe(expected);
    });

  await kit.post(start + "&keepFiles=1");
  const [whole] = await runs(1);
  expect(path.dirname(path.dirname(whole!.cwd))).toBe(drive);
  expect(whole!.args).toContain("--no-clean");
  expect(whole!.args).not.toContain("--clean");
  const kept = (args: string[]) => args[args.indexOf("--temp") + 1]!;
  expect(kept(whole!.args)).toMatch(/\/Drive\/Tome 1-files-[0-9a-f]{8}$/);
  await idle("state", "success");

  await kit.post("/api/folder/watch?preset=balanced&settle=1&keepFiles=1");
  const watched = (await runs(2))[1]!;
  expect(kept(watched.args)).toMatch(/\/Drive\/Tome 1-files-[0-9a-f]{8}$/);
  // The private copy of the book is also on the chosen drive.
  const copy = watched.args[watched.args.indexOf("-i") + 1]!;
  expect(copy.startsWith(drive + path.sep)).toBe(true);
  await kit.post("/api/folder/cancel");
  await idle("watch", "stopped");
  await kit.app.close();
  expect(await fs.readdir(drive)).toEqual([]);
}, 20_000);
