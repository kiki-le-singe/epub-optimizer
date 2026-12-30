/** Name of a book without its extension, safe on every system. */
export const safeStem = (book: string): string =>
  book.replace(/\.epub$/i, "").replace(/[\p{Cc}\\/:*?"<>|]/gu, "_");
