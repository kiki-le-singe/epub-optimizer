import crypto from "node:crypto";
import path from "node:path";
import fs from "fs-extra";
import unzipper from "unzipper";
import { getOPFPath, parseOPF } from "./epub-utils.js";
import { resolvePathInside } from "./path-safety.js";

/** How the OPF declares a cover image. */
export type CoverDeclaration = "cover-image" | "meta-cover";

export interface DeclaredCover {
  /** Absolute path inside the extracted EPUB. */
  file: string;
  /** Manifest href as written in the OPF. */
  href: string;
  mediaType: string;
  /** EPUB 3 `properties="cover-image"`, EPUB 2 `<meta name="cover">`, or both. */
  declaredBy: CoverDeclaration[];
}

/**
 * Lists the cover images declared by the OPF: the EPUB 3 `cover-image` manifest
 * property and the EPUB 2 `<meta name="cover">` element. Unsafe hrefs are skipped.
 */
export async function findDeclaredCovers(
  epubDir: string,
  opfPath?: string
): Promise<DeclaredCover[]> {
  const opf = opfPath ?? (await getOPFPath(epubDir));
  const $opf = await parseOPF(opf);
  const opfDir = path.dirname(opf);
  const coverId = $opf('metadata meta[name="cover"]').attr("content");
  const covers = new Map<string, DeclaredCover>();
  for (const element of $opf("manifest item").toArray()) {
    const item = $opf(element);
    const href = item.attr("href");
    const declaredBy: CoverDeclaration[] = [];
    if ((item.attr("properties") ?? "").split(/\s+/).includes("cover-image"))
      declaredBy.push("cover-image");
    if (coverId !== undefined && item.attr("id") === coverId) declaredBy.push("meta-cover");
    if (!href || declaredBy.length === 0) continue;
    let file: string;
    try {
      file = resolvePathInside(epubDir, opfDir, href, "cover image href");
    } catch {
      continue;
    }
    const existing = covers.get(file);
    if (existing) existing.declaredBy = [...new Set([...existing.declaredBy, ...declaredBy])];
    else covers.set(file, { file, href, mediaType: item.attr("media-type") ?? "", declaredBy });
  }
  return [...covers.values()];
}

function toArchivePath(epubDir: string, file: string): string {
  return path.relative(epubDir, file).split(path.sep).join("/");
}

function sha256(data: Buffer): string {
  return crypto.createHash("sha256").update(data).digest("hex");
}

/**
 * Records the SHA-256 of every existing declared cover image, keyed by its
 * archive path, so the final EPUB can be checked byte for byte.
 */
export async function snapshotCoverBytes(
  epubDir: string,
  covers: readonly DeclaredCover[]
): Promise<Map<string, string>> {
  const hashes = new Map<string, string>();
  for (const cover of covers) {
    if (!(await fs.pathExists(cover.file))) continue;
    hashes.set(toArchivePath(epubDir, cover.file), sha256(await fs.readFile(cover.file)));
  }
  return hashes;
}

/** Fails unless every recorded cover is in the archive with identical bytes. */
export async function assertCoversPreserved(
  archivePath: string,
  expected: ReadonlyMap<string, string>
): Promise<void> {
  if (expected.size === 0) return;
  const archive = await unzipper.Open.file(archivePath);
  const entries = new Map(archive.files.map((entry) => [entry.path.replace(/\\/g, "/"), entry]));
  for (const [name, hash] of expected) {
    const entry = entries.get(name);
    if (!entry) throw new Error(`Preserved cover image is missing from the EPUB: ${name}`);
    if (sha256(await entry.buffer()) !== hash)
      throw new Error(`Preserved cover image changed during optimization: ${name}`);
  }
}
