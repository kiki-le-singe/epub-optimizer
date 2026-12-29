import fs from "node:fs/promises";
import path from "node:path";
import type { StoragePlan } from "../storage.js";
import { hasWatchLock } from "../utils/watch-lock.js";
import { runCommand, type RunContext } from "./folder-book.js";
import type { StorageView } from "./folder-types.js";

/** Checking the results of a very large folder can be long, and must never stop a removal. */
const MAX_MINUTES = 24 * 60;

/** Finds the old versions that can go, with the read-only preview of the command line. */
export async function findOldVersions(
  view: StorageView,
  directory: string,
  /** Private file that receives the preview, which the removal needs. */
  planFile: string,
  context: RunContext
): Promise<void> {
  try {
    await fs.rm(planFile, { force: true });
    const { code, reason } = await runCommand(context, {
      minutes: MAX_MINUTES,
      args: () => [
        ...["--storage", directory, "--keep-revisions", String(view.keep)],
        ...["--storage-plan", planFile],
      ],
    });
    if (reason) throw new Error(reason);
    if (code !== 0) throw new Error("The preview failed.");
    const plan = JSON.parse(await fs.readFile(planFile, "utf8")) as StoragePlan;
    const books = new Map<string, StorageView["books"][number]>();
    for (const { input, bytes } of plan.candidates) {
      const book = books.get(input) ?? { name: path.basename(input), versions: 0, bytes: 0 };
      books.set(input, { ...book, versions: book.versions + 1, bytes: book.bytes + bytes });
    }
    view.books = [...books.values()].sort((a, b) => b.bytes - a.bytes);
    view.versions = plan.candidates.length;
    view.bytes = plan.candidateBytes;
    view.untouched = plan.protected.filter(({ name }) => !name.startsWith(".")).length;
    view.state = "ready";
  } catch {
    view.state = "failed";
    view.errorCode = context.signal.aborted ? "cancelled" : "storageFailed";
  }
}

/** Deletes exactly what the last preview announced; the command line refuses any change since. */
export async function removeOldVersions(
  view: StorageView,
  directory: string,
  planFile: string,
  context: RunContext
): Promise<void> {
  const { versions, bytes } = view;
  view.removed = undefined;
  // Stopping in the middle of a removal would leave a directory to repair by hand.
  const uninterrupted = { ...context, signal: new AbortController().signal };
  const { code } = await runCommand(uninterrupted, {
    minutes: MAX_MINUTES,
    args: () => ["--apply-storage-plan", planFile],
  }).catch(() => ({ code: null }));
  await fs.rm(planFile, { force: true });
  if (code === 0) {
    view.removed = { versions, bytes };
    Object.assign(view, { state: "ready", books: [], versions: 0, bytes: 0 });
    return;
  }
  view.state = "failed";
  view.locked = await hasWatchLock(directory);
  view.errorCode = view.locked ? "watchLocked" : "storageStopped";
}
