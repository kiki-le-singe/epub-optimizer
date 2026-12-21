import fs from "node:fs/promises";
import { constants } from "node:fs";
import unzipper from "unzipper";

/** Largest image the interface previews; larger images stay in the downloaded EPUB. */
export const MAX_PREVIEW_BYTES = 16 * 1024 * 1024;
/** Most changed images first; the rest stay in the JSON report. */
export const MAX_COMPARISONS = 24;

type Operation = "recompress" | "png-to-jpeg" | "to-webp";
/** What the page learns about one changed image: numbers and known codes, never its path. */
export interface UiImageComparison {
  /** Lowest guard score along the image's changes (1 = identical). */
  ssim: number;
  operations: Operation[];
  /** True when the guard re-encoded at higher quality to stay faithful. */
  fallback: boolean;
  beforeBytes: number;
  afterBytes: number;
}
/** Server-side pair: archive entry names stay in the job and never reach the page. */
export interface UiImagePair extends UiImageComparison {
  before: string;
  after: string;
}

const OPERATIONS = new Set<string>(["recompress", "png-to-jpeg", "to-webp"]);
const RASTER = /\.(?:jpe?g|png|gif|webp)$/i;
const safeEntry = (value: unknown): value is string =>
  typeof value === "string" &&
  value.length > 0 &&
  value.length <= 1024 &&
  !value.startsWith("/") &&
  !/[\0\\]/.test(value) &&
  !value.split("/").some((part) => part === ".." || part === "." || part === "");

/** Media type from the leading bytes; SVG and every other format are refused. */
export function imageMediaType(bytes: Buffer): string | undefined {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)
    return "image/jpeg";
  if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])))
    return "image/png";
  if (/^GIF8[79]a$/.test(bytes.subarray(0, 6).toString("latin1"))) return "image/gif";
  if (
    bytes.subarray(0, 4).toString("latin1") === "RIFF" &&
    bytes.subarray(8, 12).toString("latin1") === "WEBP"
  )
    return "image/webp";
  return undefined;
}

// The archives are written inside the job directory: refuse links and replaced files.
async function openArchive<T>(
  file: string,
  use: (directory: unzipper.CentralDirectory) => Promise<T>
): Promise<T> {
  const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.nlink !== 1) throw new Error("Unsafe archive");
    const directory = await unzipper.Open.custom({
      size: async () => stat.size,
      stream: (offset: number, length?: number) =>
        handle.createReadStream({
          start: offset,
          end: length ? offset + length : undefined,
          autoClose: false,
        }),
    });
    return await use(directory);
  } finally {
    await handle.close();
  }
}

/** File sizes by entry name; names that appear twice are left out as ambiguous. */
async function entrySizes(file: string): Promise<Map<string, number>> {
  return openArchive(file, async (directory) => {
    const sizes = new Map<string, number>();
    const repeated = new Set<string>();
    for (const entry of directory.files) {
      if (entry.type !== "File") continue;
      if (sizes.has(entry.path)) repeated.add(entry.path);
      sizes.set(entry.path, entry.uncompressedSize);
    }
    for (const name of repeated) sizes.delete(name);
    return sizes;
  });
}

/**
 * Pairs each original image with its final file from the guard records of a run report.
 * A conversion chain (PNG to JPEG, then recompression or WebP) becomes one pair, scored by
 * its lowest step. Unchanged, missing or non-raster images are left out.
 */
export async function listImagePairs(
  records: unknown,
  input: string,
  output: string,
  limit = MAX_COMPARISONS
): Promise<UiImagePair[]> {
  if (!Array.isArray(records)) return [];
  const changes = (records as Array<Record<string, unknown>>).filter(
    (record) =>
      safeEntry(record?.path) &&
      typeof record.operation === "string" &&
      OPERATIONS.has(record.operation) &&
      (record.outcome === "accepted" || record.outcome === "fallback") &&
      typeof record.ssim === "number" &&
      record.ssim >= 0 &&
      record.ssim <= 1 &&
      (record.convertedTo === undefined || safeEntry(record.convertedTo))
  ) as Array<{
    path: string;
    operation: Operation;
    outcome: "accepted" | "fallback";
    ssim: number;
    convertedTo?: string;
  }>;
  if (changes.length === 0) return [];
  const next = new Map<string, string>();
  const previous = new Map<string, string>();
  for (const change of changes)
    if (change.convertedTo && change.convertedTo !== change.path) {
      next.set(change.path, change.convertedTo);
      previous.set(change.convertedTo, change.path);
    }
  const follow = (start: string, links: Map<string, string>): string => {
    const seen = new Set([start]);
    let current = start;
    for (let link = links.get(current); link && !seen.has(link); link = links.get(current)) {
      seen.add(link);
      current = link;
    }
    return current;
  };
  const chains = new Map<string, Omit<UiImagePair, "beforeBytes" | "afterBytes">>();
  for (const change of changes) {
    const before = follow(change.path, previous);
    const chain = chains.get(before) ?? {
      before,
      after: follow(before, next),
      ssim: 1,
      operations: [],
      fallback: false,
    };
    chain.ssim = Math.min(chain.ssim, change.ssim);
    if (!chain.operations.includes(change.operation)) chain.operations.push(change.operation);
    chain.fallback ||= change.outcome === "fallback";
    chains.set(before, chain);
  }
  const [inputSizes, outputSizes] = await Promise.all([entrySizes(input), entrySizes(output)]);
  const pairs: UiImagePair[] = [];
  for (const chain of chains.values()) {
    const beforeBytes = inputSizes.get(chain.before);
    const afterBytes = outputSizes.get(chain.after);
    if (beforeBytes === undefined || afterBytes === undefined) continue;
    if (!RASTER.test(chain.before) || !RASTER.test(chain.after)) continue;
    if (beforeBytes > MAX_PREVIEW_BYTES || afterBytes > MAX_PREVIEW_BYTES) continue;
    pairs.push({ ...chain, beforeBytes, afterBytes });
  }
  return pairs.sort((a, b) => a.ssim - b.ssim).slice(0, limit);
}

/** Reads one raster image from an archive, bounded and type-checked; undefined otherwise. */
export async function readArchiveImage(
  file: string,
  name: string
): Promise<{ type: string; bytes: Buffer } | undefined> {
  return openArchive(file, async (directory) => {
    const entries = directory.files.filter((entry) => entry.path === name && entry.type === "File");
    if (entries.length !== 1 || entries[0]!.uncompressedSize > MAX_PREVIEW_BYTES) return undefined;
    const chunks: Buffer[] = [];
    let size = 0;
    // The declared size can lie: count the inflated bytes too.
    for await (const chunk of entries[0]!.stream()) {
      size += (chunk as Buffer).length;
      if (size > MAX_PREVIEW_BYTES) return undefined;
      chunks.push(chunk as Buffer);
    }
    const bytes = Buffer.concat(chunks);
    const type = imageMediaType(bytes);
    return type ? { type, bytes } : undefined;
  });
}
