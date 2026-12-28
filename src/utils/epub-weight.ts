import path from "node:path";
import type * as cheerio from "cheerio";
import { resolvePathInside } from "./path-safety.js";

/** What a file is for, in the order used when two categories weigh the same. */
export const WEIGHT_CATEGORIES = [
  "images",
  "fonts",
  "media",
  "text",
  "styles",
  "scripts",
  "other",
] as const;
export type WeightCategory = (typeof WEIGHT_CATEGORIES)[number];

/** Sizes of one archive entry. */
export interface ArchiveEntry {
  compressedBytes: number;
  bytes: number;
}

export interface WeightFile extends ArchiveEntry {
  /** Path inside the archive. */
  path: string;
  category: WeightCategory;
}

/** Where the bytes of an EPUB archive go. */
export interface EpubWeight {
  /** Categories present in the book, heaviest first. */
  categories: Array<ArchiveEntry & { category: WeightCategory; files: number }>;
  /** Archive bytes that belong to no file: ZIP headers and directory. */
  overheadBytes: number;
  /** Heaviest files once compressed, at most ten. */
  largest: WeightFile[];
}

const LARGEST_FILES = 10;
const MEDIA_TYPES: ReadonlyArray<readonly [RegExp, WeightCategory]> = [
  [/^image\//, "images"],
  [/^font\/|^application\/(?:x-)?font-|^application\/vnd\.ms-(?:opentype|fontobject)$/, "fonts"],
  [/^(?:audio|video)\//, "media"],
  [/^application\/(?:xhtml|x-dtbook)\+xml$|^text\/(?:html|x-oeb1-document)$/, "text"],
  [/^text\/(?:css|x-oeb1-css)$/, "styles"],
  [/^(?:application|text)\/(?:x-)?(?:java|ecma)script$/, "scripts"],
];
// Only for files whose declared type says nothing, such as application/octet-stream.
const EXTENSIONS: ReadonlyArray<readonly [RegExp, WeightCategory]> = [
  [/\.(?:jpe?g|png|gif|webp|svg|avif|bmp|tiff?|jxl)$/, "images"],
  [/\.(?:ttf|otf|woff2?|ttc|eot|dfont)$/, "fonts"],
  [/\.(?:mp3|m4a|aac|ogg|opus|oga|wav|flac|mp4|m4v|webm|ogv|mov)$/, "media"],
  [/\.(?:xhtml|html?)$/, "text"],
  [/\.css$/, "styles"],
  [/\.m?js$/, "scripts"],
];

/** Category of a file, from its declared media type and then from its extension. */
export function weightCategory(file: string, mediaType = ""): WeightCategory {
  const type = (mediaType.split(";", 1)[0] ?? "").trim().toLowerCase();
  const name = file.toLowerCase();
  return (
    MEDIA_TYPES.find(([pattern]) => pattern.test(type))?.[1] ??
    EXTENSIONS.find(([pattern]) => pattern.test(name))?.[1] ??
    "other"
  );
}

/** Media types declared by the manifest, by path inside the archive. */
export function manifestMediaTypes(
  epubDir: string,
  opfPath: string,
  $opf: cheerio.CheerioAPI
): Map<string, string> {
  const types = new Map<string, string>();
  for (const element of $opf("manifest item").toArray()) {
    const href = $opf(element).attr("href");
    const mediaType = $opf(element).attr("media-type");
    if (!href || !mediaType) continue;
    try {
      const file = resolvePathInside(epubDir, path.dirname(opfPath), href, "manifest href");
      types.set(path.relative(epubDir, file).split(path.sep).join("/"), mediaType);
    } catch {
      // A reference outside the book names no archive entry.
    }
  }
  return types;
}

/**
 * Splits the archive size between its files, using compressed sizes: they are what the
 * reader downloads. Null when the declared sizes do not fit in the archive.
 */
export function measureWeight(
  archiveBytes: number,
  entries: ReadonlyMap<string, ArchiveEntry>,
  mediaTypes: ReadonlyMap<string, string>
): EpubWeight | null {
  const files: WeightFile[] = [...entries].map(([file, { compressedBytes, bytes }]) => ({
    path: file,
    category: weightCategory(file, mediaTypes.get(file)),
    compressedBytes,
    bytes,
  }));
  const overheadBytes = files.reduce((left, file) => left - file.compressedBytes, archiveBytes);
  if (files.length === 0 || overheadBytes < 0) return null;
  const heaviestFirst = (a: ArchiveEntry, b: ArchiveEntry) => b.compressedBytes - a.compressedBytes;
  return {
    categories: WEIGHT_CATEGORIES.map((category) => {
      const members = files.filter((file) => file.category === category);
      const sum = (key: keyof ArchiveEntry) =>
        members.reduce((total, member) => total + member[key], 0);
      return {
        category,
        files: members.length,
        compressedBytes: sum("compressedBytes"),
        bytes: sum("bytes"),
      };
    })
      .filter(({ files: count }) => count > 0)
      .sort(heaviestFirst),
    overheadBytes,
    largest: [...files].sort(heaviestFirst).slice(0, LARGEST_FILES),
  };
}

/** Share of the archive taken by a category, in percent. */
export function weightShare(
  weight: EpubWeight,
  category: WeightCategory,
  archiveBytes: number
): number {
  const bytes = weight.categories.find((entry) => entry.category === category)?.compressedBytes;
  return archiveBytes > 0 ? ((bytes ?? 0) / archiveBytes) * 100 : 0;
}

/** A name taken from a book, without control, invisible or text-direction characters. */
export function printableName(name: string): string {
  return name.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, "\uFFFD");
}
