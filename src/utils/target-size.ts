import sharp from "sharp";
import { collectFiles, hasExtension } from "./files.js";
import { detectEpubFeatures } from "./epub-features.js";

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

/** Next image limit that would change the book processed in `directory`, if any. */
export async function nextImageLimit(
  directory: string,
  current: number
): Promise<number | undefined> {
  const limits = IMAGE_LIMITS.filter((limit) => current === 0 || limit < current);
  if (limits.length === 0) return undefined;
  // Page images of fixed-layout books always keep their dimensions.
  if ((await detectEpubFeatures(directory)).fixedLayout) return undefined;
  let longest = 0;
  for (const file of await collectFiles(directory, (name) => hasExtension(name, RASTER))) {
    // Unreadable images are reported by the processing steps, not here.
    const { width = 0, height = 0 } = await sharp(file)
      .metadata()
      .catch(() => ({}) as { width?: number; height?: number });
    longest = Math.max(longest, width, height);
  }
  return limits.find((limit) => limit < longest);
}

/** Sentence shown at the end of a run and in the HTML report. */
export function describeTargetSize(target: TargetSizeReport): string {
  const { outputBytes } = target.attempts.reduce((best, attempt) =>
    attempt.outputBytes < best.outputBytes ? attempt : best
  );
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
