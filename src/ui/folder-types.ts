import type { Preset } from "../types.js";
import type { UiOptions } from "./options.js";
import type { UiKey } from "./translations.js";

export interface FolderBook {
  name: string;
  bytes: number;
  /**
   * A "skipped" book was not finished when the run stopped. A "known" one was already optimized
   * during an earlier watch.
   */
  state: "waiting" | "running" | "success" | "failed" | "skipped" | "known";
  outputBytes?: number;
  /** Message of the command line, or a code when the interface itself stopped the book. */
  error?: string;
  errorCode?: UiKey;
}

/** Why a task on a folder ended before its end. */
export interface FolderProblem {
  error?: string;
  errorCode?: UiKey;
  /** The results folder still carries the lock of a watcher. */
  locked?: boolean;
}

export interface WatchView extends FolderProblem {
  state: "running" | "stopping" | "stopped" | "failed";
  /** The last books processed, latest first. */
  books: FolderBook[];
  /** Books processed since the start, even when the list no longer shows them. */
  total: number;
}

/** Old versions of the watched books that can be deleted. */
export interface StorageView extends FolderProblem {
  state: "searching" | "ready" | "removing" | "failed";
  /** Versions kept for each book. */
  keep: number;
  books: Array<{ name: string; versions: number; bytes: number }>;
  versions: number;
  bytes: number;
  /** Entries that the cleanup never touches: failed runs, unknown or changed files. */
  untouched: number;
  removed?: { versions: number; bytes: number };
}

/** What the page knows about the chosen folder. Paths are only shown, never read back. */
export interface FolderView extends FolderProblem {
  input: string;
  output: string;
  /** Watching needs a results folder outside the books folder. */
  watchOutput: string;
  /** The output folder already holds results or reports with the same names. */
  replaces: boolean;
  state: "ready" | "running" | "cancelling" | "success" | "failed" | "cancelled";
  books: FolderBook[];
  watch?: WatchView;
  storage?: StorageView;
}

/** The choices of the page for every book of a folder. */
export interface BookChoices {
  preset: Preset;
  options: UiOptions;
}
