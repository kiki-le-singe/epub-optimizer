/** Books in one series, shared by the local server and the browser page. */
export const MAX_BOOKS = 20;
/** Books of a folder processed at the same time, as on the command line. */
export const MAX_FOLDER_JOBS = 4;
/** Books processed together share the images allowed at the same time, and so the memory. */
export const imagesPerBook = (images: number, books: number): number =>
  Math.max(1, Math.floor(images / books));
/** Seconds without any change before a book of a watched folder is processed. */
export const SETTLE_SECONDS = { min: 1, max: 3600, decimals: 0, usual: 3 };
/** Versions of each book that the cleanup of a watched folder keeps. */
export const KEPT_VERSIONS = { min: 1, max: 1000, decimals: 0, usual: 2 };
