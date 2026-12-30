// Desktop window around the local interface: same server, same page, nothing else to install.
import {
  app,
  BrowserWindow,
  dialog,
  Menu,
  net,
  powerSaveBlocker,
  session,
  shell,
  type MessageBoxOptions,
  type WebContents,
} from "electron";
import os from "node:os";
import path from "node:path";
import type { JobView } from "../src/ui/job-view.js";
import type { FolderHost } from "../src/ui/host.js";
import { startLocalUi } from "../src/ui/server.js";
import { manageCommand } from "./command.js";
import { OpenedBooks } from "./open-books.js";
import { SavedResults } from "./results.js";
import { fill, textsFor, type DesktopTexts } from "./texts.js";
import {
  downloadPage,
  findNewVersion,
  nextWeek,
  readUpdateSettings,
  saveUpdateSettings,
  shouldCheck,
  tomorrow,
} from "./updates.js";
import { readWorkFolder, saveWorkFolder } from "./work-folder.js";

// The page remembers its settings per address, so the port must not change between two starts.
const PORT = 48787;

// Books stay on the disk of this computer: only the free space limits a series.
const MAX_BOOK_BYTES = 2 * 1024 ** 3;
const MAX_SERIES_BYTES = 8 * 1024 ** 3;

// Faster without much more memory; more images at a time gain nothing.
const imageConcurrency = Math.min(4, os.availableParallelism());

const resources = process.resourcesPath;
process.env.JAVA_HOME = path.join(resources, "java");
process.env.PATH = [path.join(resources, "java", "bin"), process.env.PATH].join(path.delimiter);
process.env.EPUBCHECK_PATH = path.join(resources, "epubcheck", "epubcheck.jar");

/** For tests on a Mac in use: no window and no Dock icon, so nothing takes the screen or the keyboard. */
const background = app.commandLine.hasSwitch("background");
if (background) {
  app.setActivationPolicy("accessory");
  // A dialog would show its window: each question gets the answer that changes nothing.
  Object.assign(dialog, {
    showMessageBox: async (...given: unknown[]) => ({
      response: (given.at(-1) as MessageBoxOptions).cancelId ?? 0,
      checkboxChecked: false,
    }),
    showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
    showErrorBox: (title: string, reason: string) => console.error(title, reason),
  });
}

const books = new OpenedBooks();
const results = new SavedResults();
let server: Awaited<ReturnType<typeof startLocalUi>>;
let window: BrowserWindow | undefined;
/** Before the page is there, no book can be lost. */
let pageLoaded = false;
let texts: DesktopTexts;

/** The page asks for a folder; only a dialog of the system, answered by the user, gives one. */
const folders: FolderHost = {
  choose: async (kind, current) => {
    await readLanguage();
    const options: Electron.OpenDialogOptions = {
      message: { input: texts.chooseBooks, output: texts.chooseResults, work: texts.chooseWork }[
        kind
      ],
      buttonLabel: texts.choose,
      defaultPath: current,
      properties: ["openDirectory", ...(kind === "input" ? [] : (["createDirectory"] as const))],
    };
    const { canceled, filePaths } = await (window
      ? dialog.showOpenDialog(window, options)
      : dialog.showOpenDialog(options));
    return canceled ? undefined : filePaths[0];
  },
  reveal: async (directory) => {
    const problem = await shell.openPath(directory);
    if (problem) throw new Error(problem);
  },
  saveWorkFolder: (directory) => saveWorkFolder(workFolderFile(), directory),
};
const workFolderFile = (): string => path.join(app.getPath("userData"), "work-folder.json");

/** A Mac left alone would fall asleep in the middle of a book. Its screen can still turn off. */
let working = 0;
let awake: number | undefined;
function stayAwake(ended: Promise<unknown>): void {
  if (working++ === 0) awake = powerSaveBlocker.start("prevent-app-suspension");
  const finish = (): void => {
    if (--working === 0) powerSaveBlocker.stop(awake!);
  };
  ended.then(finish, finish);
}

async function startServer(): Promise<typeof server> {
  folders.workFolder = await readWorkFolder(workFolderFile());
  const options = {
    ...{ folders, maxUploadBytes: MAX_BOOK_BYTES, maxKeptBytes: MAX_SERIES_BYTES },
    ...{ imageConcurrency, onProcess: stayAwake },
  };
  try {
    return await startLocalUi({ ...options, port: PORT });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE") throw error;
    return startLocalUi({ ...options, port: 0 });
  }
}

const isOurs = (address: string): boolean =>
  URL.canParse(address) && new URL(address).origin === server.url;

function restrict(contents: WebContents): void {
  contents.on("will-navigate", (event) => {
    if (!isOurs(event.url)) event.preventDefault();
  });
  // Compared images open in their own window; other links go to the browser.
  contents.setWindowOpenHandler(({ url }) => {
    if (isOurs(url)) return { action: "allow" };
    if (url.startsWith("https://")) void shell.openExternal(url);
    return { action: "deny" };
  });
}

/** The language chosen in the page, which can differ from the language of the computer. */
async function readLanguage(): Promise<void> {
  const language: unknown = await window?.webContents
    .executeJavaScript("document.documentElement.lang")
    .catch(() => undefined);
  if (typeof language === "string" && language) texts = textsFor(language);
}

function ask(options: MessageBoxOptions): Promise<Electron.MessageBoxReturnValue> {
  return window ? dialog.showMessageBox(window, options) : dialog.showMessageBox(options);
}

async function readJobs(): Promise<JobView[]> {
  const response = await session.defaultSession.fetch(`${server.url}/api/jobs`);
  if (!response.ok) throw new Error("The books of this session cannot be read.");
  return response.json();
}

/** The page protects the books of a series that it has not sent yet, as it does in a browser. */
async function pageRefusesToClose(): Promise<boolean> {
  const answer: unknown = await window?.webContents.executeJavaScript(
    `window.dispatchEvent(new Event("beforeunload", { cancelable: true }))`
  );
  return answer === false;
}

/** Unlike a browser page, this window takes the results with it when it closes. */
async function leave(): Promise<void> {
  const risk =
    pageLoaded &&
    (await Promise.race([
      Promise.all([readJobs(), pageRefusesToClose()]).then(
        ([jobs, refused]) => refused || results.wouldLose(jobs)
      ),
      // A page that no longer answers may still hold books.
      new Promise<boolean>((resolve) => setTimeout(resolve, 2000, true)),
    ]).catch(() => true));
  if (risk) {
    await readLanguage();
    const { response } = await ask({
      type: "question",
      message: texts.leaveTitle,
      detail: texts.leaveDetail,
      buttons: [texts.leave, texts.stay],
      defaultId: 1,
      cancelId: 1,
    });
    if (response !== 0) return;
  }
  window?.destroy();
}

const updateFile = (): string => path.join(app.getPath("userData"), "updates.json");

/** Offers a new version. A check asked by the user also tells when there is none. */
async function checkForUpdates(asked: boolean): Promise<void> {
  const settings = await readUpdateSettings(updateFile());
  const now = Date.now();
  if (!asked && !shouldCheck(settings, now)) return;
  const current = app.getVersion();
  const values = { current };
  let version: string | undefined;
  try {
    version = await findNewVersion(current, process.arch, (url, init) => net.fetch(url, init));
  } catch {
    if (!asked) return;
    await readLanguage();
    await ask({ type: "warning", message: texts.checkFailed, detail: texts.checkFailedDetail });
    return;
  }
  let next = tomorrow(now);
  if (version || asked) await readLanguage();
  if (version) {
    const { response } = await ask({
      type: "info",
      message: fill(texts.newVersion, { version }),
      detail: fill(texts.newVersionDetail, values),
      buttons: [texts.download, texts.later],
      defaultId: 0,
      cancelId: 1,
    });
    if (response === 0) await shell.openExternal(downloadPage(version));
    else next = nextWeek(now);
  } else if (asked) {
    await ask({
      type: "info",
      message: texts.upToDate,
      detail: fill(texts.upToDateDetail, values),
    });
  }
  // The menu may have changed the other setting while the question was open.
  await saveUpdateSettings(updateFile(), { ...(await readUpdateSettings(updateFile())), next });
}

/** Asks one thing at a time, even if the menu is used again. */
let managingCommand = false;
async function openCommand(): Promise<void> {
  if (managingCommand) return;
  managingCommand = true;
  try {
    await readLanguage();
    const launcher = path.join(resources, "bin", "epub-optimizer");
    await manageCommand({ launcher, installed: app.isInApplicationsFolder(), texts, ask });
  } finally {
    managingCommand = false;
  }
}

async function setMenu(): Promise<void> {
  const { atStart } = await readUpdateSettings(updateFile());
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: app.name,
        submenu: [
          { role: "about", label: texts.about },
          { type: "separator" },
          { id: "updates", label: texts.updates, click: () => void checkForUpdates(true) },
          {
            id: "updates-at-start",
            label: texts.updatesAtStart,
            type: "checkbox",
            checked: atStart,
            click: ({ checked }) =>
              void saveUpdateSettings(updateFile(), { atStart: checked, next: 0 }),
          },
          { id: "command", label: texts.command, click: () => void openCommand() },
          {
            label: texts.licenses,
            click: () => void shell.openPath(path.join(resources, "licenses")),
          },
          { type: "separator" },
          { role: "hide", label: texts.hide },
          { type: "separator" },
          { role: "quit", label: texts.quit },
        ],
      },
      {
        label: texts.edit,
        submenu: [
          { role: "undo", label: texts.undo },
          { role: "redo", label: texts.redo },
          { type: "separator" },
          { role: "cut", label: texts.cut },
          { role: "copy", label: texts.copy },
          { role: "paste", label: texts.paste },
          { role: "selectAll", label: texts.selectAll },
        ],
      },
      {
        label: texts.window,
        submenu: [
          { role: "minimize", label: texts.minimize },
          { role: "close", label: texts.close },
        ],
      },
    ])
  );
}

async function open(): Promise<void> {
  server = await startServer();
  const { defaultSession } = session;
  defaultSession.setPermissionRequestHandler((_contents, _permission, answer) => answer(false));
  defaultSession.on("will-download", (_event, item) => {
    item.setSaveDialogOptions({
      defaultPath: path.join(app.getPath("downloads"), item.getFilename()),
    });
    item.once("done", (_done, state) => {
      // A failed reading only means that closing asks once more.
      if (state === "completed")
        readJobs().then(
          (jobs) => results.remember(item.getURL(), jobs),
          () => undefined
        );
    });
  });
  const main = new BrowserWindow({
    width: 1180,
    height: 860,
    minWidth: 380,
    minHeight: 480,
    show: false,
    title: "EPUB Optimizer",
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  window = main;
  let leaving = false;
  if (!background) main.once("ready-to-show", () => main.show());
  main.on("close", (event) => {
    event.preventDefault();
    if (leaving) return;
    leaving = true;
    void leave().finally(() => (leaving = false));
  });
  main.on("closed", () => {
    window = undefined;
    app.quit();
  });
  try {
    await main.loadURL(server.url);
  } catch (error) {
    // Closing the window stops the loading: this is not a failed start.
    if (!main.isDestroyed()) throw error;
  }
  if (main.isDestroyed()) return;
  pageLoaded = true;
  await readLanguage();
  await setMenu();
  if (main.isDestroyed()) return;
  void books.giveTo(main.webContents);
  void checkForUpdates(false);
}

function focus(): void {
  if (background) return;
  if (window?.isMinimized()) window.restore();
  window?.focus();
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("web-contents-created", (_event, contents) => restrict(contents));
  app.on("second-instance", focus);
  app.on("open-file", (event, file) => {
    event.preventDefault();
    books.add(file);
    if (!window) return;
    focus();
    void books.giveTo(window.webContents);
  });
  // Stop Java and remove the temporary books before leaving.
  let closed = false;
  app.on("will-quit", (event) => {
    if (closed || !server) return;
    event.preventDefault();
    void server.close().finally(() => {
      closed = true;
      app.quit();
    });
  });
  app
    .whenReady()
    .then(() => {
      texts = textsFor(app.getLocale());
      return open();
    })
    .catch((error: unknown) => {
      const reason = error instanceof Error ? error.message : String(error);
      dialog.showErrorBox((texts ?? textsFor("en")).startFailed, reason);
      app.exit(1);
    });
}
