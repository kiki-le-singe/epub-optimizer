import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { collectFiles, hasExtension } from "./files.js";
import { detectEpubFeatures } from "./epub-features.js";
import type { ImageQualityRecord } from "./image-quality-record.js";

/**
 * Longest image side tried in turn, in pixels. Smaller dimensions are a more reliable lever than
 * lower quality, which the image quality guard partly undoes. Under 800 pixels, a full-page
 * image becomes hard to read on an e-reader.
 */
const IMAGE_LIMITS = [1600, 1200, 1000, 800];
const MEGABYTE = 1_000_000;
const RASTER = new Set([".jpg", ".jpeg", ".png", ".webp", ".avif"]);

export interface TargetSizeReport {
  /** Requested size in bytes. */
  bytes: number;
  reached: boolean;
  /** Image limit of the version that was kept, in pixels; 0 means original dimensions. */
  maxImageDim: number;
  /** Every version that was built, in order. */
  attempts: Array<{ maxImageDim: number; outputBytes: number }>;
  /** Present when the target was missed and WebP images, not requested, could make it lighter. */
  webpSuggested?: true;
}

/** Requested size in bytes, from decimal megabytes (1 MB = 1,000,000 bytes). */
export function resolveTargetSize(options: {
  targetSize?: unknown;
  preset?: string;
  lossless?: boolean;
}): number | undefined {
  if (options.targetSize === undefined) return undefined;
  const megabytes = options.targetSize;
  if (typeof megabytes !== "number" || !Number.isFinite(megabytes) || megabytes <= 0)
    throw new Error("--target-size must be a positive number of megabytes.");
  if (options.lossless || options.preset === "lossless")
    throw new Error("--target-size cannot be combined with the lossless preset.");
  return Math.max(1, Math.round(megabytes * MEGABYTE));
}

export function formatMegabytes(bytes: number): string {
  return `${(bytes / MEGABYTE).toFixed(2)} MB`;
}

/** A version of the book built for a target size. */
export interface BookVersion {
  /** Image limit in pixels; 0 means original dimensions. */
  maxImageDim: number;
  outputBytes: number;
  /** Its images, by path. */
  images: ReadonlyMap<string, BookImage>;
}
interface BookImage {
  longest: number;
  bytes: number;
  /** The image quality guard refused the usual compression at this limit. */
  guarded: boolean;
}

/** Images of the book processed in `directory`; none when their dimensions must not change. */
export async function measureImages(
  directory: string,
  quality: readonly ImageQualityRecord[] = []
): Promise<BookVersion["images"]> {
  const images = new Map<string, BookImage>();
  const guarded = new Set(
    quality
      .filter(({ outcome }) => outcome !== "accepted")
      .map((record) => record.convertedTo ?? record.path)
  );
  // Page images of fixed-layout books always keep their dimensions.
  if ((await detectEpubFeatures(directory)).fixedLayout) return images;
  for (const file of await collectFiles(directory, (name) => hasExtension(name, RASTER))) {
    // Unreadable images are reported by the processing steps, not here.
    const { width = 0, height = 0 } = await sharp(file)
      .metadata()
      .catch(() => ({}) as { width?: number; height?: number });
    const { size } = await fs.stat(file);
    const name = path.relative(directory, file).split(path.sep).join("/");
    images.set(name, {
      longest: Math.max(width, height),
      bytes: size,
      guarded: guarded.has(name),
    });
  }
  return images;
}

/** Size of the book if its images shrank as much as their surface; they usually shrink less. */
function optimisticBytes({ outputBytes, images }: BookVersion, limit: number): number {
  let bytes = outputBytes;
  for (const image of images.values())
    if (image.longest > limit) bytes -= image.bytes * (1 - (limit / image.longest) ** 2);
  return bytes;
}

/**
 * Whether larger limits can only give a heavier book than `version`. Usually true, but the image
 * quality guard may keep an image, or encode it better, at one limit and not at another; an image
 * may also not get lighter than in the first version. The next limit could save all the bytes of
 * such images: they must weigh little next to what the others would gain there.
 */
function lighterThanLargerLimits(version: BookVersion, first: BookVersion): boolean {
  const limit = version.maxImageDim;
  const next = Math.min(...IMAGE_LIMITS.filter((larger) => larger > limit));
  let growth = 0;
  let stubborn = 0;
  for (const [file, before] of first.images) {
    if (before.longest <= limit) continue;
    const after = version.images.get(file);
    if (!after || after.guarded || after.bytes >= before.bytes) {
      stubborn += after?.bytes ?? before.bytes;
    } else if (!before.guarded) {
      // Between two known sizes, bytes follow a power of the image side. An image barely larger
      // than the limit hardly grows.
      const step = Math.log(Math.min(next, before.longest) / limit);
      const share = step / Math.log(before.longest / limit);
      growth += after.bytes ** (1 - share) * before.bytes ** share - after.bytes;
    }
  }
  // Half of it, since this growth is an estimate.
  return stubborn <= growth / 2;
}

/**
 * Image limit to try after `versions`, the first one being the usual result; undefined when the
 * largest limit that fits is known, or when none does. Limits that look hopeless are skipped,
 * then ruled out by the result of a smaller one, or tried after all.
 */
export function nextImageLimit(
  versions: readonly BookVersion[],
  targetBytes: number
): number | undefined {
  const [first, ...retries] = versions;
  if (!first || first.outputBytes <= targetBytes) return undefined;
  let longest = 0;
  for (const image of first.images.values()) longest = Math.max(longest, image.longest);
  const unclear = retries.filter((version) => !lighterThanLargerLimits(version, first));
  let fitting = 0;
  let tooHeavy = first.maxImageDim || Infinity;
  for (const version of retries) {
    if (version.outputBytes <= targetBytes) fitting = Math.max(fitting, version.maxImageDim);
    else if (!unclear.includes(version)) tooHeavy = Math.min(tooHeavy, version.maxImageDim);
  }
  const left = IMAGE_LIMITS.filter(
    (limit) =>
      limit < longest &&
      limit > fitting &&
      limit < tooHeavy &&
      !retries.some((version) => version.maxImageDim === limit)
  );
  // Without a clear trend, only trying every limit in order finds the best one.
  if (unclear.length > 0) return left[0];
  // Something fits: the next larger limit either fits too, or rules out all the others.
  if (fitting > 0) return left.at(-1);
  return left.find((limit) => optimisticBytes(first, limit) <= targetBytes) ?? left.at(-1);
}

/** Sentence shown at the end of a run and in the HTML report. */
export function describeTargetSize(target: TargetSizeReport): string {
  const { outputBytes } = target.attempts.find(
    (attempt) => attempt.maxImageDim === target.maxImageDim
  )!;
  const images =
    target.maxImageDim > 0
      ? `image limit: ${target.maxImageDim} pixels`
      : "original image dimensions";
  return target.reached
    ? `Target size reached: ${formatMegabytes(outputBytes)} for ${formatMegabytes(target.bytes)} requested (${images}).`
    : `Target size not reached: ${formatMegabytes(outputBytes)} for ${formatMegabytes(target.bytes)} requested. ` +
        (target.webpSuggested
          ? `This is the lightest version without WebP images (${images}). ` +
            "--convert-webp may reduce it further, but older e-readers may not display WebP."
          : `This is the lightest version that keeps images readable (${images}).`);
}
