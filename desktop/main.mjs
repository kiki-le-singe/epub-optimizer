// Desktop window around the local interface: same server, same page, nothing else to install.
import { app, BrowserWindow, dialog, Menu, session, shell } from "electron";
import path from "node:path";
import { startLocalUi } from "./dist/src/ui/server.js";

// The page remembers its settings per address, so the port must not change between two starts.
const PORT = 48787;
const french = () => app.getLocale().startsWith("fr");
const say = (fr, en) => (french() ? fr : en);

const resources = process.resourcesPath;
process.env.JAVA_HOME = path.join(resources, "java");
process.env.PATH = [path.join(resources, "java", "bin"), process.env.PATH].join(path.delimiter);
process.env.EPUBCHECK_PATH = path.join(resources, "epubcheck", "epubcheck.jar");

let server;
let window;
let asking = false;
/** Optimized books already saved by the user. */
const saved = new Set();

async function startServer() {
  try {
    return await startLocalUi({ port: PORT });
  } catch (error) {
    if (error.code !== "EADDRINUSE") throw error;
    return startLocalUi({ port: 0 });
  }
}

const ours = (address) => URL.canParse(address) && new URL(address).origin === server.url;

function secure(contents) {
  contents.on("will-navigate", (event) => {
    if (!ours(event.url)) event.preventDefault();
  });
  // Compared images open in their own window; other links go to the browser.
  contents.setWindowOpenHandler(({ url }) => {
    if (ours(url)) return { action: "allow" };
    if (url.startsWith("https://")) void shell.openExternal(url);
    return { action: "deny" };
  });
}

/** Whether leaving now would lose a book in progress or an optimized book that was not saved. */
async function wouldLoseWork() {
  try {
    const response = await session.defaultSession.fetch(`${server.url}/api/jobs`);
    if (!response.ok) return true;
    return (await response.json()).some(
      ({ id, state, summary }) =>
        ["uploading", "running", "cancelling"].includes(state) || (summary && !saved.has(id))
    );
  } catch {
    return true;
  }
}

/** Unlike a browser page, this window takes the results with it when it closes. */
async function leave() {
  if (await wouldLoseWork()) {
    const { response } = await dialog.showMessageBox(window, {
      type: "question",
      message: say("Quitter EPUB Optimizer ?", "Quit EPUB Optimizer?"),
      detail: say(
        "Les livres en cours et les résultats non enregistrés seront perdus.",
        "Books in progress and unsaved results will be lost."
      ),
      buttons: [say("Quitter", "Quit"), say("Rester", "Stay")],
      defaultId: 1,
      cancelId: 1,
    });
    if (response !== 0) return;
  }
  window.destroy();
}

async function rememberSaved(address) {
  const id = /\/api\/jobs\/([a-f0-9-]{36})\/download$/.exec(address)?.[1];
  if (id) saved.add(id);
  if (!address.endsWith("/api/jobs/download")) return;
  const response = await session.defaultSession.fetch(`${server.url}/api/jobs`);
  for (const job of await response.json()) if (job.summary) saved.add(job.id);
}

function setMenu() {
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: app.name,
        submenu: [
          { role: "about", label: say("À propos d’EPUB Optimizer", "About EPUB Optimizer") },
          { type: "separator" },
          { role: "hide", label: say("Masquer EPUB Optimizer", "Hide EPUB Optimizer") },
          { type: "separator" },
          { role: "quit", label: say("Quitter EPUB Optimizer", "Quit EPUB Optimizer") },
        ],
      },
      {
        label: say("Édition", "Edit"),
        submenu: [
          { role: "undo", label: say("Annuler", "Undo") },
          { role: "redo", label: say("Rétablir", "Redo") },
          { type: "separator" },
          { role: "cut", label: say("Couper", "Cut") },
          { role: "copy", label: say("Copier", "Copy") },
          { role: "paste", label: say("Coller", "Paste") },
          { role: "selectAll", label: say("Tout sélectionner", "Select All") },
        ],
      },
      {
        label: say("Fenêtre", "Window"),
        submenu: [
          { role: "minimize", label: say("Réduire", "Minimize") },
          { role: "close", label: say("Fermer", "Close") },
        ],
      },
    ])
  );
}

async function open() {
  server = await startServer();
  setMenu();
  const { defaultSession } = session;
  defaultSession.setPermissionRequestHandler((_contents, _permission, answer) => answer(false));
  defaultSession.on("will-download", (_event, item) => {
    item.setSaveDialogOptions({
      defaultPath: path.join(app.getPath("downloads"), item.getFilename()),
    });
    item.once("done", (_done, state) => {
      if (state === "completed") rememberSaved(item.getURL()).catch(() => {});
    });
  });
  window = new BrowserWindow({
    width: 1180,
    height: 860,
    minWidth: 380,
    minHeight: 480,
    show: false,
    title: "EPUB Optimizer",
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  window.once("ready-to-show", () => window.show());
  window.on("close", (event) => {
    event.preventDefault();
    if (asking) return;
    asking = true;
    void leave().finally(() => (asking = false));
  });
  window.on("closed", () => app.quit());
  await window.loadURL(server.url);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("web-contents-created", (_event, contents) => secure(contents));
  app.on("second-instance", () => {
    if (window?.isMinimized()) window.restore();
    window?.focus();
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
    .then(open)
    .catch((error) => {
      dialog.showErrorBox(
        say("EPUB Optimizer n’a pas pu démarrer", "EPUB Optimizer could not start"),
        error instanceof Error ? error.message : String(error)
      );
      app.exit(1);
    });
}
