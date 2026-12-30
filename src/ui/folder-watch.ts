import type { Args } from "../types.js";
import { hasWatchLock } from "../utils/watch-lock.js";
import { runWatch, type WatchProgress } from "../watch.js";
import { optimizeBook, StoppedBook, type RunContext } from "./folder-book.js";
import type { BookChoices, WatchView } from "./folder-types.js";

/** The page shows the last books; the page of the results folder lists them all. */
const MAX_SHOWN_BOOKS = 200;

export interface WatchChoices extends BookChoices {
  /** Seconds without any change before a book is processed. */
  settle: number;
}

/**
 * Optimizes each new book of a folder until the user stops it. It is the watcher of the command
 * line, with a process for each book. Never rejects: the page reads how it ended.
 */
export async function watchFolder(
  view: WatchView,
  /** Directory of the results of each book shown. */
  directories: Map<string, string>,
  folder: { input: string; output: string },
  { settle, ...choices }: WatchChoices,
  context: RunContext
): Promise<void> {
  const follow = ({ name, state, directory, bytes, sizes, error }: WatchProgress): void => {
    const others = view.books.filter((book) => book.name !== name);
    if (directory) directories.set(name, directory);
    if (state === "interrupted") {
      view.books = others;
      return;
    }
    if (state !== "running") view.total++;
    const earlier = view.books.find((book) => book.name === name);
    const book = {
      ...{ name, bytes, state },
      ...(state === "success" ? { outputBytes: sizes?.outputBytes } : {}),
      ...(state === "failed" ? { error: error?.slice(0, 600), errorCode: earlier?.errorCode } : {}),
    };
    view.books = [book, ...others].slice(0, MAX_SHOWN_BOOKS);
  };
  // These options do not change a result.
  const unrelated = { minutes: undefined, concurrency: undefined, keepFiles: undefined };
  const settings = { ...choices.options, ...unrelated };
  try {
    await runWatch(
      { watch: folder.input, outputDir: folder.output, watchSettleMs: settle * 1000 } as Args,
      {
        signal: context.signal,
        tempParent: context.store.workingDirectory,
        settings: { preset: choices.preset, ...settings },
        onBook: follow,
        runBook: async (target, { onReport }) => {
          const running = () => view.books.find(({ state }) => state === "running");
          try {
            await optimizeBook(context, target, running()?.name ?? "", choices, [], onReport);
          } catch (error) {
            if (!(error instanceof StoppedBook)) throw error;
            // The book was not at fault: the next watch starts it again.
            if (error.reason === "cancelled") return false;
            const book = running();
            if (book) book.errorCode = error.reason;
            throw error;
          }
        },
      }
    );
    view.state = "stopped";
  } catch (error) {
    view.state = "failed";
    // A watcher removes its own lock when it ends: this one belongs to another.
    view.locked = await hasWatchLock(folder.output);
    view.errorCode = view.locked ? "watchLocked" : "watchFailed";
    if (!view.locked)
      view.error = (error instanceof Error ? error.message : String(error)).slice(0, 600);
  }
}
