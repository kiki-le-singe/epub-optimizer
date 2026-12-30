import os from "node:os";
import path from "node:path";
import { HttpError } from "./http.js";

/** What only the desktop application can do. The page never chooses a path by itself. */
export interface FolderHost {
  /** Shows the folder dialog of the system; undefined when the user cancels it. */
  choose: (
    kind: "input" | "output" | "work",
    current: string | undefined
  ) => Promise<string | undefined>;
  /** Shows a folder in the file manager. */
  reveal: (directory: string) => Promise<void>;
  /** The working folder of the last visit, and how to remember another one. */
  workFolder?: string;
  saveWorkFolder?: (directory: string | undefined) => Promise<void>;
}

/** A path as the page shows it. */
export const shownPath = (directory: string): string => {
  const home = os.homedir() + path.sep;
  return directory.startsWith(home) ? path.join("~", directory.slice(home.length)) : directory;
};

/** Asks the user for a folder; an open dialog no longer holds a server that closes. */
export function askFolder(
  host: FolderHost,
  closed: AbortSignal,
  kind: Parameters<FolderHost["choose"]>[0],
  current?: string
): Promise<string | undefined> {
  return new Promise((resolve, reject) => {
    const stop = () => reject(new HttpError(503, "shutdown"));
    if (closed.aborted) return stop();
    closed.addEventListener("abort", stop, { once: true });
    host
      .choose(kind, current)
      .then(resolve, reject)
      .finally(() => closed.removeEventListener("abort", stop));
  });
}
