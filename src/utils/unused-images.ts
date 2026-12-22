import fs from "node:fs/promises";
import path from "node:path";
import type { CheerioAPI } from "cheerio";
import { resolvePathInside } from "./path-safety.js";
import { xmlDecoder } from "./xml-dtd.js";

/** Binary formats that cannot mention an image by name. */
const BINARY_RE =
  /\.(?:png|jpe?g|gif|webp|avif|bmp|tiff?|ico|otf|ttf|woff2?|eot|mp[34]|m4[abv]|aac|og[agv]|opus|wav|webm|pdf)$/i;

/** One spelling for names that may be percent-encoded, escaped or decomposed. */
function normalize(text: string): string {
  return text
    .replace(/&#(?:x([0-9a-f]{1,6})|(\d{1,7}));/gi, (match, hex?: string, decimal?: string) => {
      const code = hex ? parseInt(hex, 16) : Number(decimal);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    })
    .replace(/&(amp|apos|quot);/gi, (_match, name: string) =>
      name.toLowerCase() === "amp" ? "&" : name.toLowerCase() === "apos" ? "'" : '"'
    )
    .replace(/(?:%[0-9a-f]{2})+/gi, (match) => {
      try {
        return decodeURIComponent(match);
      } catch {
        return match;
      }
    })
    .normalize("NFC")
    .toLowerCase();
}

/** Files that the package itself uses: covers, reading order, fallbacks, guide and links. */
function packageReferences(epubDir: string, opfPath: string, $opf: CheerioAPI): Set<string> {
  const ids = new Set<string | undefined>([
    $opf('metadata meta[name="cover"]').attr("content"),
    ...$opf("spine itemref")
      .toArray()
      .map((element) => $opf(element).attr("idref")),
    ...$opf("manifest item[fallback]")
      .toArray()
      .map((element) => $opf(element).attr("fallback")),
  ]);
  const hrefs = $opf("manifest item")
    .toArray()
    .map((element) => $opf(element))
    .filter(
      (item) =>
        ids.has(item.attr("id")) ||
        (item.attr("properties") ?? "").split(/\s+/).includes("cover-image")
    )
    .map((item) => item.attr("href"));
  for (const element of $opf("guide reference, link").toArray())
    hrefs.push($opf(element).attr("href"));
  const files = new Set<string>();
  for (const href of hrefs) {
    if (!href) continue;
    try {
      files.add(resolvePathInside(epubDir, path.dirname(opfPath), href, "package reference"));
    } catch {
      // External links and unsafe paths do not point to an image of this book.
    }
  }
  return files;
}

/**
 * Finds manifest images that no file of the book mentions, comparing file names only: an
 * image that shares its name with a used one is not reported.
 * @returns Absolute paths, or null when scripts could build image names.
 */
export async function findUnusedImages(
  epubDir: string,
  opfPath: string,
  $opf: CheerioAPI,
  images: ReadonlySet<string>
): Promise<Set<string> | null> {
  const used = packageReferences(epubDir, opfPath, $opf);
  const candidates = new Map(
    [...images]
      .filter((file) => !used.has(file))
      .map((file) => [file, normalize(path.basename(file))])
  );
  if (candidates.size === 0) return new Set();
  const scripted = $opf("manifest item")
    .toArray()
    .some((element) => /(?:java|ecma)script/i.test($opf(element).attr("media-type") ?? ""));
  const entries = await fs.readdir(epubDir, { recursive: true, withFileTypes: true });
  let inline = false;
  for (const entry of entries) {
    const file = path.join(entry.parentPath, entry.name);
    // The package lists every image, used or not.
    if (!entry.isFile() || file === opfPath || BINARY_RE.test(entry.name)) continue;
    const bytes = await fs.readFile(file);
    const text = xmlDecoder(bytes.subarray(0, 4)).decode(bytes);
    const content = normalize(text);
    for (const [image, name] of candidates)
      if (image !== file && content.includes(name)) candidates.delete(image);
    if (candidates.size === 0) return new Set();
    if (/\.m?js$/i.test(entry.name) || /<(?:[\w.-]+:)?script[\s>/]/i.test(text)) inline = true;
  }
  return scripted || inline ? null : new Set(candidates.keys());
}
