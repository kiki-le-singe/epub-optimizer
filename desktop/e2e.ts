// Drives the built application like a user, with a generated book: pnpm test:desktop [path to .app]
// Its windows only appear on GitHub, or with --front: elsewhere, someone may be using this Mac.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
// @ts-expect-error Native Node TypeScript requires the source extension.
import { createEpub, createFixtureEpubStructure } from "../scripts/e2e-epubcheck.ts";
// @ts-expect-error Native Node TypeScript requires the source extension.
import { createFontFixture } from "../scripts/font-fixtures.ts";
// @ts-expect-error Native Node TypeScript requires the source extension.
import { installerName } from "./updates.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const [given] = process.argv.slice(2).filter((argument) => argument !== "--front");
const front = Boolean(process.env.CI) || process.argv.includes("--front");
const bundle = path.resolve(
  given ?? path.join(here, `build/out/EPUB Optimizer-darwin-${process.arch}/EPUB Optimizer.app`)
);
const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "epub-desktop-e2e-")));
const temporary = path.join(root, "tmp");
const profile = path.join(root, "profile");
const book = path.join(root, "Livre d’essai.epub");
const secondBook = path.join(root, "Deuxième livre.epub");
const fontBook = path.join(root, "Polices.epub");
const savedBook = path.join(root, "saved.epub");
const folder = path.join(root, "Mes livres");
const shelf = path.join(root, "Résultats");
const inbox = path.join(root, "À traiter");
const watched = path.join(root, "À traiter-optimized");
const drive = path.join(root, "Disque externe");
const log = path.join(root, "application.log");

async function waitFor<T>(
  read: () => Promise<T | undefined | false>,
  what: string,
  seconds = 30
): Promise<T> {
  const deadline = Date.now() + seconds * 1000;
  for (;;) {
    const value = await read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out: ${what}`);
    await delay(100);
  }
}

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  await new Promise((resolve) => server.close(resolve));
  return port;
}

/** Runs JavaScript in the page or in the main process through the DevTools protocol. */
class Inspector {
  private readonly port: number;
  private readonly pathname: string | undefined;
  constructor(port: number, pathname?: string) {
    this.port = port;
    this.pathname = pathname;
  }
  async run<T>(expression: string, seconds?: number): Promise<T> {
    const target = await waitFor(
      async () => {
        const list = await fetch(`http://127.0.0.1:${this.port}/json/list`).then(
          (response) =>
            response.json() as Promise<Array<{ url: string; webSocketDebuggerUrl: string }>>,
          () => []
        );
        return list.find(
          ({ url }) =>
            !this.pathname || (URL.canParse(url) && new URL(url).pathname === this.pathname)
        );
      },
      "the inspector did not answer",
      seconds
    );
    const socket = new WebSocket(target.webSocketDebuggerUrl);
    try {
      await new Promise((resolve, reject) => {
        socket.onopen = resolve;
        socket.onerror = () => reject(new Error("Inspector connection failed."));
      });
      const answer = new Promise<string>((resolve, reject) => {
        socket.onmessage = ({ data }) => resolve(String(data));
        socket.onclose = () => reject(new Error("The application closed the inspector."));
      });
      const params = {
        expression,
        awaitPromise: true,
        returnByValue: true,
        userGesture: true,
        includeCommandLineAPI: true,
      };
      socket.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params }));
      const { result } = JSON.parse(await answer);
      if (result.exceptionDetails)
        throw new Error(result.exceptionDetails.exception?.description ?? "Script failed.");
      return result.result.value as T;
    } finally {
      socket.close();
    }
  }
}

interface Running {
  child: ChildProcess;
  page: Inspector;
  main: Inspector;
}

/** Starts with the few variables the Finder gives, so nothing installed here can help. */
async function launch(): Promise<Running> {
  const [pagePort, mainPort] = [await freePort(), await freePort()];
  const output = await fs.open(log, "a");
  const child = spawn(
    path.join(bundle, "Contents/MacOS/EPUB Optimizer"),
    [
      `--user-data-dir=${profile}`,
      `--remote-debugging-port=${pagePort}`,
      `--inspect=${mainPort}`,
      "--lang=en",
      ...(front ? [] : ["--background"]),
    ],
    {
      env: { HOME: os.homedir(), TMPDIR: temporary, PATH: "/usr/bin:/bin:/usr/sbin:/sbin" },
      stdio: ["ignore", output.fd, output.fd],
    }
  );
  await output.close();
  return { child, page: new Inspector(pagePort, "/"), main: new Inspector(mainPort) };
}

/** Starts, then waits for the page and the menu. */
async function start(): Promise<Running> {
  const running = await launch();
  // macOS checks every file of the application before its very first start.
  await waitFor(
    () => running.page.run<boolean>(`document.querySelector("#file") !== null`, 180),
    "the page did not appear"
  );
  // The menu comes just after the page: a slow Mac shows the difference.
  await waitFor(
    () =>
      running.main.run<boolean>(
        `Boolean(require("electron").Menu.getApplicationMenu()?.getMenuItemById("command"))`
      ),
    "the menu did not appear"
  );
  // Answers the questions of the application, which would otherwise wait for a click.
  await running.main.run(`(() => {
    const { dialog, session, shell } = require("electron");
    globalThis.questions = [];
    globalThis.details = [];
    globalThis.answer = 1;
    globalThis.opened = [];
    globalThis.chosen = [];
    globalThis.revealed = [];
    dialog.showOpenDialog = async (_window, options) => {
      const directory = chosen.shift();
      return { canceled: !directory, filePaths: directory ? [directory] : [] };
    };
    shell.openPath = async (directory) => { revealed.push(directory); return ""; };
    dialog.showMessageBox = async (_window, options) => {
      questions.push(options.message);
      details.push(options.detail);
      return { response: answer, checkboxChecked: false };
    };
    shell.openExternal = async (url) => void opened.push(url);
    session.defaultSession.on("will-download", (_event, item) =>
      item.setSavePath(${JSON.stringify(savedBook)}));
  })()`);
  return running;
}

const questions = (app: Running): Promise<string[]> => app.main.run(`globalThis.questions`);
const click = (app: Running, label: string): Promise<void> =>
  app.page.run(`(() => {
    const label = ${JSON.stringify(label)};
    const found = [...document.querySelectorAll("a, button")]
      .find((item) => item.innerText.trim().startsWith(label));
    if (!found || found.disabled) throw new Error("Not available: " + label);
    found.click();
  })()`);
const lastJob = (app: Running): Promise<{ state: string; summary?: Record<string, number> }> =>
  app.page.run(`fetch("/api/jobs").then((answer) => answer.json()).then((jobs) => jobs.at(-1))`);
/** The last book, once it is neither being copied nor processed. */
const lastResult = (app: Running): ReturnType<typeof lastJob> =>
  waitFor(
    async () => {
      const job = await lastJob(app);
      return job && !["uploading", "running"].includes(job.state) && job;
    },
    "the book was not processed",
    60
  );
/** The application asks macOS not to fall asleep, as "pmset" lists it. */
const keepsAwake = (app: Running): boolean =>
  spawnSync("pmset", ["-g", "assertions"], { encoding: "utf8" })
    .stdout.split("\n")
    .some((line) => line.includes(`pid ${app.child.pid}(`) && line.includes("IdleSleep"));
const quit = (app: Running): Promise<void> =>
  app.main.run<void>(
    `(() => { const { app } = require("electron"); setTimeout(() => app.quit(), 50); })()`
  );

async function expectClosed({ child }: Running): Promise<void> {
  await waitFor(async () => child.exitCode !== null || child.signalCode !== null, "still open");
  assert.equal(child.exitCode, 0, "The application did not close normally.");
  const left = (await fs.readdir(temporary)).filter((name) => name.startsWith("epub-ui-"));
  assert.deepEqual(left, [], "Temporary books were not removed.");
  const { stdout } = spawnSync("ps", ["-axo", "command"], { encoding: "utf8" });
  const processes = stdout.split("\n").filter((line) => line.startsWith(bundle));
  assert.deepEqual(processes, [], "A process of the application is still running.");
}

async function openFromFinder(app: Running, files: string[], title: string): Promise<void> {
  // The Finder and the Dock send dropped books the same way.
  const { status, stderr } = spawnSync("open", [...(front ? [] : ["-g"]), "-a", bundle, ...files], {
    encoding: "utf8",
  });
  assert.equal(status, 0, stderr);
  await waitFor(
    () =>
      app.page.run(`document.querySelector("#file-title").innerText === ${JSON.stringify(title)}`),
    "the opened books were not selected"
  );
}

async function checkFirstVisit(): Promise<void> {
  const app = await start();
  const isVisible = `require("electron").BrowserWindow.getAllWindows()[0].isVisible()`;
  if (front) await waitFor(() => app.main.run<boolean>(isVisible), "the window did not appear");
  else assert.equal(await app.main.run(isVisible), false);
  assert.equal(await app.page.run("typeof require + typeof process"), "undefinedundefined");
  await app.page.run(`localStorage.setItem("epub-optimizer-language", "fr"); undefined`);
  await quit(app);
  await expectClosed(app);
  console.log("✓ closes without a question when there is nothing to lose");
}

/** Nothing can be lost before the page is there: no question, and no error either. */
async function checkEarlyQuit(): Promise<void> {
  const app = await launch();
  await waitFor(
    () =>
      app.main.run<boolean>(`(() => {
        let electron;
        try {
          electron = require("electron");
        } catch {
          // The inspector answers before Electron is ready.
          return false;
        }
        const { app, BrowserWindow } = electron;
        if (!BrowserWindow?.getAllWindows().length) return false;
        setTimeout(() => app.quit());
        return true;
      })()`),
    "the application did not start"
  );
  await expectClosed(app);
  console.log("✓ closes without a question before the page is there");
}

async function checkBook(): Promise<void> {
  const app = await start();
  assert.equal(await app.page.run("document.documentElement.lang"), "fr");
  console.log("✓ keeps the settings of the last visit");

  await openFromFinder(app, [book], "Livre d’essai.epub");
  console.log("✓ selects a book dropped on the icon");

  await click(app, "Optimiser mon EPUB");
  await quit(app);
  await waitFor(async () => (await questions(app)).length === 1, "no question while working");
  const job = await lastResult(app);
  assert.equal(job.state, "success");
  assert.equal(job.summary?.errors, 0);
  console.log("✓ optimizes the book and validates it with its own Java and EPUBCheck");

  await quit(app);
  await waitFor(async () => (await questions(app)).length === 2, "no question before a loss");
  assert.equal((await questions(app))[1], "Quitter EPUB Optimizer ?");
  await waitFor(
    () =>
      app.page
        .run(
          `[...document.querySelectorAll("a")].some((item) => item.innerText.includes("Télécharger"))`
        )
        .then(Boolean),
    "no download"
  );
  await click(app, "Télécharger");
  const saved = await waitFor(() => fs.stat(savedBook).catch(() => undefined), "nothing was saved");
  assert.equal(saved.size, job.summary?.outputBytes);
  await delay(500);
  await quit(app);
  await expectClosed(app);
  console.log("✓ asks before losing a result, and no longer once it is saved");
}

/** The settings of the command line work with the tools packed in the application. */
async function checkAdvancedSettings(): Promise<void> {
  const app = await start();
  await openFromFinder(app, [fontBook], "Polices.epub");
  // Several images at a time, unlike the interface in a container.
  assert.equal(
    await app.page.run(`document.getElementById("concurrency").placeholder`),
    String(Math.min(4, os.availableParallelism()))
  );
  for (const id of ["fonts", "repair"])
    await app.page.run(`document.getElementById(${JSON.stringify(id)}).click()`);
  await click(app, "Optimiser mon EPUB");
  const job = await lastResult(app);
  assert.equal(job.state, "success");
  const report = await app.page.run<{
    steps: Array<{ name: string; status: string }>;
    resources: Array<{ path: string; beforeBytes: number; afterBytes: number }>;
  }>(
    `fetch("/api/jobs").then((answer) => answer.json())
      .then((jobs) => fetch("/api/jobs/" + jobs.at(-1).id + "/json"))
      .then((answer) => answer.json())`
  );
  const repair = report.steps.find(({ name }) => name === "Repair XHTML");
  assert.equal(repair?.status, "success");
  const font = report.resources.find((resource) => resource.path.endsWith("fixture.ttf"));
  assert.ok(font && font.afterBytes < font.beforeBytes, "The font was not made lighter.");
  // The page learns the end of the book a moment after the server.
  await waitFor(
    () => app.page.run<boolean>(`document.getElementById("reset")?.disabled === false`),
    "the settings cannot be reset"
  );
  await click(app, "Tout remettre par défaut");
  await app.main.run(`globalThis.answer = 0; undefined`);
  await quit(app);
  await expectClosed(app);
  console.log("✓ applies the advanced settings, fonts included");
}

/** The working folder, the files kept there, and a settings file that the terminal reads. */
async function checkWorkFolder(): Promise<void> {
  let app = await start();
  const isChecked = (id: string) =>
    app.page.run<boolean>(`document.getElementById(${JSON.stringify(id)}).checked`);
  const shows = (text: string) =>
    waitFor(
      () => app.page.run<boolean>(`document.body.textContent.includes(${JSON.stringify(text)})`),
      `not shown: ${text}`
    );
  assert.equal(await app.page.run(`document.getElementById("keep-files").disabled`), true);
  await app.page.run(`document.getElementById("advanced").open = true; undefined`);
  await chooseFolder(app, "Choisir un autre dossier", drive, "Disque externe");
  await waitFor(
    () => app.page.run<boolean>(`!document.getElementById("keep-files").disabled`),
    "the files cannot be kept"
  );
  for (const id of ["keep-files", "grayscale"])
    await app.page.run(`document.getElementById(${JSON.stringify(id)}).click()`);
  await openFromFinder(app, [book], "Livre d’essai.epub");
  await click(app, "Optimiser mon EPUB");
  assert.equal((await lastResult(app)).state, "success");
  await waitFor(
    () => app.page.run<boolean>(`!document.getElementById("settings-save").disabled`),
    "the settings cannot be saved"
  );
  await fs.rm(savedBook, { force: true });
  await click(app, "Enregistrer mes réglages");
  const settings = await waitFor(
    () => fs.readFile(savedBook, "utf8").catch(() => ""),
    "the settings were not saved"
  );
  assert.deepEqual(JSON.parse(settings), {
    ...{ preset: "balanced", grayscale: true, strict: true, clean: false },
  });
  await app.main.run(`globalThis.answer = 0; undefined`);
  await quit(app);
  await expectClosed(app);
  // Only the files of the book are left, for the user.
  const [kept, ...others] = await fs.readdir(drive);
  assert.match(kept!, /^Livre d’essai-files-[0-9a-f]{8}$/u);
  assert.deepEqual(others, []);
  await fs.access(path.join(drive, kept!, "META-INF", "container.xml"));

  // The command of the terminal applies the same file.
  const file = path.join(root, "settings.json");
  await fs.rename(savedBook, file);
  const { status, stderr } = spawnSync(
    path.join(bundle, "Contents/Resources/bin/epub-optimizer"),
    ["Livre d’essai.epub", "-o", "terminal.epub", "--config", file, "--clean"],
    {
      cwd: root,
      encoding: "utf8",
      env: { HOME: os.homedir(), TMPDIR: temporary, PATH: "/usr/bin:/bin" },
    }
  );
  assert.equal(status, 0, stderr);
  await fs.rm(path.join(root, "terminal.epub"));

  app = await start();
  await shows("Disque externe");
  assert.equal(await isChecked("keep-files"), true);
  await app.page.run(`(() => {
    const input = document.getElementById("settings-file");
    const data = new DataTransfer();
    data.items.add(new File(['{"preset":"lossless","jobs":2}'], "settings.json"));
    input.files = data.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  })()`);
  await shows("Réglages chargés, sauf ceux qui ne peuvent pas servir ici : jobs.");
  assert.equal(await isChecked("keep-files"), false);
  await click(app, "Tout remettre par défaut");
  await app.page.run(`document.getElementById("advanced").open = true; undefined`);
  await click(app, "Dossier habituel");
  await waitFor(
    () => app.page.run<boolean>(`document.getElementById("keep-files").disabled`),
    "the usual folder did not come back"
  );
  await quit(app);
  await expectClosed(app);
  assert.deepEqual(await fs.readdir(drive), [kept]);
  console.log("✓ works in the chosen folder, keeps the files there and shares its settings");
}

/** Between two analyses, only the page knows that a book is still waiting. */
async function checkSeries(): Promise<void> {
  const app = await start();
  await openFromFinder(app, [book, secondBook], "2 livres choisis");
  await app.page.run(`(() => {
    const { send } = XMLHttpRequest.prototype;
    let sent = 0;
    XMLHttpRequest.prototype.send = function (...content) {
      if (++sent === 1) send.apply(this, content);
      else window.held = true;
    };
  })()`);
  await click(app, "Analyser sans modifier");
  await waitFor(() => app.page.run("window.held === true"), "the second book was not reached");
  assert.equal((await lastJob(app)).state, "success");
  await quit(app);
  await waitFor(async () => (await questions(app)).length === 1, "no question before a loss");
  await app.main.run(`globalThis.answer = 0; undefined`);
  await quit(app);
  await expectClosed(app);
  console.log("✓ asks before losing the books of a series that are still waiting");
}

async function checkUpdates(): Promise<void> {
  const app = await start();
  const press = `require("electron").Menu.getApplicationMenu().getMenuItemById("updates").click()`;
  const answerWith = (version: string): Promise<void> =>
    app.main.run(
      `require("electron").net.fetch = async () => Response.json(${JSON.stringify({
        tag_name: `v${version}`,
        draft: false,
        prerelease: false,
        assets: [{ name: installerName(process.arch) }],
      })}); globalThis.answer = 0; ${press}; undefined`
    );
  await answerWith("0.0.1");
  await waitFor(async () => (await questions(app)).length === 1, "no answer about the version");
  assert.equal((await questions(app))[0], "Vous avez la dernière version");
  await answerWith("999.0.0");
  await waitFor(async () => (await questions(app)).length === 2, "the version was not announced");
  assert.equal((await questions(app))[1], "La version 999.0.0 est disponible");
  assert.deepEqual(await app.main.run(`globalThis.opened`), [
    "https://github.com/kiki-le-singe/epub-optimizer/releases/tag/v999.0.0",
  ]);
  await quit(app);
  await expectClosed(app);
  console.log("✓ announces a new version and opens its page");
}

interface Folder {
  state: string;
  output: string;
  books: FolderBook[];
  watch?: { state: string; books: FolderBook[]; locked?: boolean };
  storage?: { state: string; versions: number; removed?: { versions: number } };
}
interface FolderBook {
  name: string;
  state: string;
  bytes: number;
  outputBytes?: number;
}
const currentFolder = (app: Running): Promise<Folder | null> =>
  app.page.run(`fetch("/api/folder").then((answer) => answer.json())`);
/** Answers the folder dialog of the system, which a test cannot click. */
async function chooseFolder(
  app: Running,
  label: string,
  directory: string,
  shown: string
): Promise<void> {
  await app.main.run(`chosen.push(${JSON.stringify(directory)}); undefined`);
  await click(app, label);
  await waitFor(
    () => app.page.run<boolean>(`document.body.innerText.includes(${JSON.stringify(shown)})`),
    `the folder was not chosen: ${shown}`
  );
}

/** The same work as "--batch" on the command line, with the folder dialogs of the system. */
async function checkFolder(): Promise<void> {
  const app = await start();
  const current = () => currentFolder(app);
  await chooseFolder(app, "Choisir un dossier", folder, "3 EPUB ·");
  await chooseFolder(app, "Changer", shelf, "Résultats");
  await click(app, "Optimiser tout le dossier");
  const done = await waitFor(
    async () => {
      const now = await current();
      return now && !["ready", "running"].includes(now.state) ? now : undefined;
    },
    "the folder was not processed",
    90
  );
  // A file that is not a book does not stop the others.
  assert.deepEqual(
    done.books.map(({ name, state }) => `${name} ${state}`),
    ["Abîmé.epub failed", "Polices.epub success", "Un.epub success"]
  );
  assert.equal(done.state, "failed");
  assert.deepEqual((await fs.readdir(shelf)).sort(), [
    "Polices-optimized.epub",
    "Un-optimized.epub",
    "batch-report.html",
    "batch-report.json",
    "reports",
  ]);
  for (const { name, outputBytes } of done.books.slice(1)) {
    const { size } = await fs.stat(path.join(shelf, name.replace(".epub", "-optimized.epub")));
    assert.equal(size, outputBytes);
  }
  await waitFor(
    () => app.page.run<boolean>(`document.body.innerText.includes("Livres non optimisés")`),
    "the end of the folder is not shown"
  );
  await click(app, "Ouvrir le dossier des résultats");
  assert.deepEqual(await waitFor(() => app.main.run<string[]>("revealed"), "not shown"), [shelf]);
  console.log("✓ optimizes a whole folder into the chosen one");

  // Earlier results stay as they are when the application closes in the middle of a folder.
  await app.page.run(`document.getElementById("folder-replace").click()`);
  await delay(200);
  await click(app, "Optimiser tout le dossier");
  await waitFor(async () => (await current())?.state === "running", "the folder did not start");
  await waitFor(
    () => app.page.run<boolean>(`document.getElementById("folder").innerText.includes("Arrêter")`),
    "the page does not follow the folder"
  );
  await quit(app);
  await waitFor(async () => (await questions(app)).length === 1, "no question while working");
  await app.main.run(`globalThis.answer = 0; undefined`);
  await quit(app);
  await expectClosed(app);
  const left = (await fs.readdir(shelf)).filter((name) => name.startsWith("."));
  assert.deepEqual(left, [], "Unfinished files were left in the results folder.");
  for (const name of ["Polices-optimized.epub", "Un-optimized.epub"])
    assert.ok((await fs.stat(path.join(shelf, name))).size > 0, `${name} was lost.`);
  assert.equal((await fs.readdir(folder)).length, 3, "The folder of books was changed.");
  console.log("✓ stops cleanly in the middle of a folder, and keeps the earlier results");
}

/** The same work as "--watch", then as "--storage", on the command line. */
async function checkWatch(): Promise<void> {
  const app = await start();
  await fs.mkdir(inbox);
  // A watcher that was killed leaves its lock: only the user can say that nothing uses it.
  await fs.mkdir(watched);
  const { pid } = spawnSync("/usr/bin/true");
  await fs.writeFile(path.join(watched, ".epub-watch.lock"), JSON.stringify({ pid }));
  await chooseFolder(app, "Choisir un dossier", inbox, "0 EPUB ·");
  await click(app, "Commencer la surveillance");
  await waitFor(async () => (await currentFolder(app))?.watch?.locked, "the lock was ignored");
  await waitFor(
    () => app.page.run<boolean>(`!!document.getElementById("unlock")`),
    "nothing offers to free the folder"
  );
  await click(app, "Libérer le dossier");
  await waitFor(
    () => app.page.run<boolean>(`!document.getElementById("watch")`),
    "the folder was not freed"
  );

  const watchUntil = async (states: string[]): Promise<void> => {
    await waitFor(
      async () => {
        const watch = (await currentFolder(app))?.watch;
        const seen = watch?.books.map(({ name, state }) => `${name} ${state}`).sort();
        return watch?.state === "running" && seen?.join() === states.join();
      },
      `the watched folder did not reach: ${states.join()}`,
      90
    );
  };
  const stop = async (): Promise<void> => {
    await click(app, "Arrêter");
    await waitFor(
      () =>
        app.page.run<boolean>(`document.body.innerText.includes("La surveillance est arrêtée")`),
      "the watch did not stop"
    );
  };
  const versions = async (): Promise<string[]> =>
    (await fs.readdir(watched)).filter((name) => /-[a-f0-9]{64}-/.test(name));
  await click(app, "Commencer la surveillance");
  await watchUntil([]);
  await fs.copyFile(book, path.join(inbox, "Un.epub"));
  await fs.writeFile(path.join(inbox, "Abîmé.epub"), "not a book");
  await watchUntil(["Abîmé.epub failed", "Un.epub success"]);
  await waitFor(async () => !keepsAwake(app), "the Mac cannot sleep while the watch waits");
  await click(app, "Ouvrir le dossier des résultats");
  assert.equal(
    await waitFor(() => app.main.run<string | undefined>("revealed.at(-1)"), "not shown"),
    watched
  );
  await stop();
  await fs.access(path.join(watched, "index.html"));
  assert.ok(!(await fs.readdir(watched)).includes(".epub-watch.lock"), "The lock was left.");
  console.log("✓ watches a folder and optimizes the books added to it");

  // A changed book gets a second version; the cleanup then keeps the latest one.
  await fs.copyFile(fontBook, path.join(inbox, "Un.epub"));
  await click(app, "Commencer la surveillance");
  await watchUntil(["Abîmé.epub failed", "Un.epub success"]);
  await stop();
  assert.equal((await versions()).filter((name) => name.startsWith("Un-")).length, 2);
  await app.page.run(
    `(() => {
      const input = document.getElementById("storage-keep");
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "1");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    })()`
  );
  await click(app, "Chercher les anciennes versions");
  await waitFor(
    async () => (await currentFolder(app))?.storage?.versions === 1,
    "the old version was not found"
  );
  assert.equal((await versions()).length, 3, "Something was deleted by the search.");
  await waitFor(
    () => app.page.run<boolean>(`!!document.getElementById("storage-remove")`),
    "nothing offers to delete the old version"
  );
  await app.page.run(`document.getElementById("storage-remove").click()`);
  await waitFor(
    async () => (await currentFolder(app))?.storage?.removed?.versions === 1,
    "the old version was not deleted"
  );
  // Until the page shows the end, closing would ask a question.
  await waitFor(
    () => app.page.run<boolean>(`document.body.innerText.includes("Versions supprimées : 1")`),
    "the end of the cleanup is not shown"
  );
  const kept = await versions();
  // The failed book stays: its report explains why.
  assert.deepEqual(kept.map((name) => name.split("-")[0]).sort(), ["Ab_m_", "Un"]);
  assert.deepEqual((await fs.readdir(inbox)).sort(), ["Abîmé.epub", "Un.epub"]);
  await quit(app);
  await expectClosed(app);
  console.log("✓ deletes the old versions of a watched book, and nothing else");
}

/** The command of the terminal, added in a folder of this test instead of /usr/local/bin. */
async function checkCommand(): Promise<void> {
  const app = await start();
  const link = path.join(root, "bin", "epub-optimizer");
  await fs.mkdir(path.dirname(link));
  let asked = 0;
  const press = async (installed: boolean, answer: number, expected: string[]): Promise<void> => {
    await app.main.run(`(() => {
      const { app, Menu } = require("electron");
      app.isInApplicationsFolder = () => ${installed};
      globalThis.answer = ${answer};
      Menu.getApplicationMenu().getMenuItemById("command").click();
    })()`);
    asked += expected.length;
    await waitFor(async () => (await questions(app)).length >= asked, `not asked: ${expected[0]}`);
    assert.deepEqual((await questions(app)).slice(-expected.length), expected);
  };
  await app.main.run(`(() => {
    const { join } = require("node:path");
    const file = join(process.resourcesPath, "app/dist/desktop/command.js");
    require(file).commandLink.path = ${JSON.stringify(link)};
  })()`);
  await press(false, 0, ["Placez d’abord EPUB Optimizer dans le dossier Applications"]);
  await press(true, 1, ["Ajouter la commande epub-optimizer au terminal ?"]);
  // Nothing goes further unless the application really uses the folder of this test.
  const detail = await app.main.run<string>("details.at(-1)");
  assert.ok(detail.includes(path.dirname(link)), detail);
  await assert.rejects(fs.lstat(link));
  await press(true, 0, [
    "Ajouter la commande epub-optimizer au terminal ?",
    "La commande epub-optimizer est prête",
  ]);

  const run = (...args: string[]) =>
    spawnSync("epub-optimizer", args, {
      cwd: root,
      encoding: "utf8",
      env: {
        HOME: os.homedir(),
        TMPDIR: temporary,
        // An unusable Java on this computer changes nothing.
        JAVA_HOME: "/nowhere",
        PATH: `${path.dirname(link)}:/usr/bin:/bin`,
      },
    });
  const version = await app.main.run<string>(`require("electron").app.getVersion()`);
  assert.equal(run("--version").stdout.trim(), version);
  assert.equal(run("missing.epub").status, 1);
  const { status, stderr } = run(
    ...["Polices.epub", "-o", "terminal.epub", "--fonts", "--strict", "--report-json", "t.json"]
  );
  assert.equal(status, 0, stderr);
  const report = JSON.parse(await fs.readFile(path.join(root, "t.json"), "utf8"));
  assert.equal(report.success, true);
  assert.ok(
    (await fs.stat(path.join(root, "terminal.epub"))).size < (await fs.stat(fontBook)).size
  );

  await press(true, 1, [
    "La commande epub-optimizer est prête",
    "La commande epub-optimizer a été retirée",
  ]);
  await assert.rejects(fs.lstat(link));
  await quit(app);
  await expectClosed(app);
  console.log("✓ adds the command of the terminal, which works alone, then removes it");
}

/** A book that is being processed must not leave Java or files behind. */
async function checkInterruption(): Promise<void> {
  const app = await start();
  await openFromFinder(app, [book], "Livre d’essai.epub");
  await app.main.run(`globalThis.answer = 0; undefined`);
  assert.ok(!keepsAwake(app), "The Mac cannot sleep while nothing is processed.");
  await click(app, "Optimiser mon EPUB");
  await waitFor(async () => (await lastJob(app))?.state === "running", "the book did not start");
  await waitFor(async () => keepsAwake(app), "the Mac can sleep in the middle of a book");
  await quit(app);
  await expectClosed(app);
  console.log("✓ stops cleanly in the middle of a book");
}

const keep = setTimeout(() => {
  console.error("The desktop test took too long.");
  process.exit(1);
}, 600_000);
try {
  await fs.mkdir(temporary);
  await fs.mkdir(profile);
  // No request to GitHub at startup: the check is tested separately, with a prepared answer.
  await fs.writeFile(path.join(profile, "updates.json"), JSON.stringify({ atStart: false }));
  const structure = path.join(root, "structure");
  await createFixtureEpubStructure(structure);
  await createEpub(book, structure);
  await fs.copyFile(book, secondBook);
  const fonts = path.join(root, "fonts");
  await createFontFixture(fonts);
  await createEpub(fontBook, fonts);
  await fs.mkdir(folder);
  await fs.mkdir(shelf);
  await fs.mkdir(drive);
  await fs.copyFile(book, path.join(folder, "Un.epub"));
  await fs.copyFile(fontBook, path.join(folder, "Polices.epub"));
  await fs.writeFile(path.join(folder, "Abîmé.epub"), "not a book");
  await checkFirstVisit();
  await checkEarlyQuit();
  await checkBook();
  await checkAdvancedSettings();
  await checkWorkFolder();
  await checkFolder();
  await checkWatch();
  await checkSeries();
  await checkUpdates();
  await checkCommand();
  await checkInterruption();
} catch (error) {
  // Only a generated book was opened: this output holds nothing private.
  console.error(await fs.readFile(log, "utf8").catch(() => "The application did not start."));
  throw error;
} finally {
  clearTimeout(keep);
  const { stdout } = spawnSync("pgrep", ["-f", "--", `--user-data-dir=${profile}`], {
    encoding: "utf8",
  });
  for (const id of stdout.split("\n").filter(Boolean)) {
    try {
      // After a failure, a polite request would make the application ask its question again.
      process.kill(Number(id), "SIGKILL");
    } catch {
      // Already closed.
    }
  }
  await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
}
