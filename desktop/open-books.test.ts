import type { WebContents } from "electron";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { OpenedBooks } from "./open-books.js";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

/** A page that receives files, and can be busy with a book. */
function page() {
  const state = { busy: false, closed: false, chosen: [] as string[][], attached: false };
  const contents = {
    isDestroyed: () => state.closed,
    executeJavaScript: async () => {
      if (state.closed) throw new Error("closed");
      return !state.busy;
    },
    debugger: {
      isAttached: () => state.attached,
      attach: () => (state.attached = true),
      detach: () => (state.attached = false),
      sendCommand: async (command: string, params?: { files?: string[] }) => {
        if (command === "DOM.setFileInputFiles") state.chosen.push(params!.files!);
        return { root: { nodeId: 1 }, nodeId: 2 };
      },
    },
  };
  return { state, contents: contents as unknown as WebContents };
}

it("gives the books of one drop together, and only books", async () => {
  const { state, contents } = page();
  const books = new OpenedBooks();
  books.add("/books/a.epub");
  const given = books.giveTo(contents);
  // macOS announces the other files a moment later.
  books.add("/books/B.EPUB");
  books.add("/books/a.epub");
  books.add("/books/notes.txt");
  void books.giveTo(contents);
  await vi.advanceTimersByTimeAsync(1000);
  await given;
  expect(state.chosen).toEqual([["/books/a.epub", "/books/B.EPUB"]]);
  expect(state.attached).toBe(false);
});

it("waits for the end of the current book", async () => {
  const { state, contents } = page();
  state.busy = true;
  const books = new OpenedBooks();
  books.add("/books/next.epub");
  const given = books.giveTo(contents);
  await vi.advanceTimersByTimeAsync(5000);
  expect(state.chosen).toEqual([]);
  state.busy = false;
  await vi.advanceTimersByTimeAsync(1000);
  await given;
  expect(state.chosen).toEqual([["/books/next.epub"]]);
});

it("stops when the window closes, and does nothing without a book", async () => {
  const { state, contents } = page();
  state.busy = true;
  const books = new OpenedBooks();
  await books.giveTo(contents);
  books.add("/books/next.epub");
  const given = books.giveTo(contents);
  await vi.advanceTimersByTimeAsync(1000);
  state.closed = true;
  await vi.advanceTimersByTimeAsync(1000);
  await given;
  expect(state.chosen).toEqual([]);
});
