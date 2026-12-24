import { reportAdaptation, reportInfo, reportWarning } from "../utils/diagnostics.js";
import fs from "fs-extra";
import { extractEPUB } from "./archive-processor.js";
import { processHTML } from "./html-processor.js";
import { optimizeImages } from "./image-processor.js";
import type { Args } from "../types.js";
import { subsetFonts } from "./font-processor.js";
import { convertPngToJpeg } from "./image-converter.js";
import { minifyJavaScript } from "./js-processor.js";
import { optimizeSVGs } from "./svg-optimizer.js";
import { addLazyLoadingToImages } from "./lazy-img.js";
import { assertSafeTempDir } from "../utils/temp-dir.js";
import path from "node:path";
import { assertDistinctInputOutput, assertSafeOutputTarget } from "../utils/output-transaction.js";
import { detectEpubFeatures } from "../utils/epub-features.js";
import { assertNoInternalDtdSubsets } from "../utils/xml-dtd.js";
import { resolvePngBackground } from "../utils/pipeline-options.js";
import { convertToWebp } from "./webp-converter.js";
import { recompressPngFiles } from "./png-recompressor.js";
import { resolveMinImageSsim } from "../utils/image-quality.js";
import type { ImageQualityRecord } from "../utils/image-quality-record.js";
import { findDeclaredCovers } from "../utils/epub-cover.js";

export interface ContentProcessingOptions {
  runStep?: <T>(name: string, operation: () => Promise<T> | T) => Promise<T>;
  skipStep?: (name: string, reason: string) => void;
  afterExtract?: (tempDir: string) => Promise<void> | void;
  /** Receives the measured visual similarity of each lossy image re-encode. */
  onImageQuality?: (record: ImageQualityRecord) => void;
}

/**
 * Extract the EPUB and run its content processors without publishing an output.
 * The shared optimization pipeline validates and publishes the resulting candidate.
 * @param args Resolved optimization options.
 * @returns Metadata about the run.
 */
export async function processEpubContent(
  args: Args,
  options: ContentProcessingOptions = {}
): Promise<{ success: boolean; input: string; output: string }> {
  const resolvedArgs = args;
  const pngBackground = resolvePngBackground(resolvedArgs);
  const minSsim = resolveMinImageSsim(resolvedArgs.minImageSsim);
  const runStep =
    options.runStep ?? (async <T>(_name: string, operation: () => Promise<T> | T) => operation());
  const skipStep = options.skipStep ?? (() => {});

  // Validate inputs
  if (!(await fs.pathExists(resolvedArgs.input))) {
    throw new Error(`Input file not found: ${resolvedArgs.input}`);
  }
  if (!(await fs.stat(resolvedArgs.input)).isFile()) {
    throw new Error(`Input path must point to a regular file: ${resolvedArgs.input}`);
  }
  assertDistinctInputOutput(resolvedArgs.input, resolvedArgs.output);
  await assertSafeOutputTarget(resolvedArgs.output);
  resolvedArgs.temp = assertSafeTempDir(resolvedArgs.temp, {
    inputPath: resolvedArgs.input,
    outputPath: resolvedArgs.output,
  });

  // Create parent directory for output if it doesn't exist
  const outputDir = path.dirname(path.resolve(resolvedArgs.output));
  if (outputDir !== path.parse(outputDir).root) {
    await fs.ensureDir(outputDir);
  }

  // 1. Extract EPUB file
  await runStep("Extract EPUB", () => extractEPUB(resolvedArgs.input, resolvedArgs.temp));
  reportInfo(`📦 Extracted ${resolvedArgs.input} to ${resolvedArgs.temp}`);

  // 1b. Detect special EPUB shapes early so we degrade gracefully instead of
  //     silently corrupting them: refuse DRM-encrypted books, leave obfuscated
  //     fonts untouched, and keep fixed-layout page images at their native size.
  await runStep("Analyze EPUB structure", async () => {
    await assertNoInternalDtdSubsets(resolvedArgs.temp);
    const features = await detectEpubFeatures(resolvedArgs.temp);
    if (features.encryptionKind === "drm") {
      throw new Error(
        "EPUB contains encrypted/DRM-protected resources (META-INF/encryption.xml). " +
          "Optimizing would corrupt the protected content, so the operation was refused."
      );
    }
    if (features.encryptionKind === "obfuscation") {
      reportAdaptation(
        "protected-fonts",
        "⚠️  Obfuscated embedded fonts detected (META-INF/encryption.xml); optimizing " +
          "everything else and leaving the fonts untouched."
      );
      resolvedArgs.fonts = false;
    }
    if (features.fixedLayout && resolvedArgs.maxImageDim > 0) {
      reportAdaptation(
        "fixed-layout",
        "⚠️  Fixed-layout (pre-paginated) EPUB detected; disabling image downscaling " +
          "to keep page images aligned with the declared viewport."
      );
      resolvedArgs.maxImageDim = 0;
    }
  });

  if (options.afterExtract) {
    await runStep("Analyze input content", () => options.afterExtract?.(resolvedArgs.temp));
  }

  // 1c. --preserve-cover: every image step leaves the declared cover untouched.
  //     The pipeline also checks its bytes in the candidate archive.
  let preserved = new Set<string>();
  if (resolvedArgs.preserveCover) {
    const covers = await findDeclaredCovers(resolvedArgs.temp);
    preserved = new Set(covers.map((cover) => cover.file));
    if (covers.length === 0)
      reportWarning(
        "⚠️  --preserve-cover: no cover image is declared in the OPF; nothing to keep."
      );
    else
      reportInfo(
        `🖼️  Keeping the cover unchanged: ${covers.map((cover) => cover.href).join(", ")}`
      );
  }

  // 2. Process HTML and CSS files
  await runStep("Optimize HTML/CSS", () => processHTML(resolvedArgs.temp));
  reportInfo("🔄 Optimized HTML/CSS files");

  // 3. Minify JavaScript
  await runStep("Minify JavaScript", () => minifyJavaScript(resolvedArgs.temp));
  reportInfo("🔄 Minified JavaScript files");

  // 4. Convert eligible PNGs to JPEG; alpha needs an explicit background.
  // Resize is chained into the same
  //    sharp pass so converted JPEGs don't need a follow-up downscale — step
  //    5 skips them to avoid a double recompression.
  const maxImageDim = resolvedArgs.maxImageDim > 0 ? resolvedArgs.maxImageDim : undefined;
  // Applied within each encode below, never as a separate pass over the images.
  const grayscale = resolvedArgs.grayscale === true;
  // 4a. Optional WebP conversion runs first, on original pixels, so an image is
  //     never encoded twice. Converted files are skipped by the steps below.
  let convertedWebps = new Set<string>();
  if (resolvedArgs.convertWebp && !resolvedArgs.lossless) {
    convertedWebps = await runStep("Convert images to WebP", () =>
      convertToWebp(resolvedArgs.temp, {
        quality: resolvedArgs.jpgQuality,
        concurrency: resolvedArgs.imageConcurrency,
        maxDim: maxImageDim,
        grayscale,
        minSsim,
        onQuality: options.onImageQuality,
        skip: preserved,
      })
    );
    reportInfo("🖼️  Converted images to WebP");
  } else {
    skipStep("Convert images to WebP", "Enable with --convert-webp (EPUB 3 only).");
  }

  let convertedJpegs = new Set<string>();
  if (resolvedArgs.convertPng && !resolvedArgs.lossless) {
    convertedJpegs = await runStep("Convert PNG to JPEG", () =>
      convertPngToJpeg(
        resolvedArgs.temp,
        resolvedArgs.jpgQuality,
        resolvedArgs.imageConcurrency,
        maxImageDim,
        pngBackground,
        { grayscale, minSsim, onQuality: options.onImageQuality, skip: preserved }
      )
    );
    reportInfo("🖼️  Converted PNG to JPEG");
  } else {
    skipStep(
      "Convert PNG to JPEG",
      resolvedArgs.lossless ? "Disabled by lossless preset." : "Disabled by CLI option."
    );
  }

  // 5. Single-pass image optimization: resize + re-encode in one sharp
  //    pipeline (replaces the old downscale + optimize split).
  if (!resolvedArgs.lossless) {
    await runStep("Optimize images", () =>
      optimizeImages(resolvedArgs.temp, {
        jpegQuality: resolvedArgs.jpgQuality,
        pngQuality: resolvedArgs.pngQuality,
        maxDim: maxImageDim,
        grayscale,
        skip: new Set([...convertedJpegs, ...convertedWebps, ...preserved]),
        concurrency: resolvedArgs.imageConcurrency,
        minSsim,
        onQuality: options.onImageQuality,
      })
    );
    reportInfo("🖼️  Optimized image files");
  } else {
    skipStep("Optimize images", "Disabled by lossless preset.");
  }

  // 5b. The lossless preset can still compress the pixel data of PNGs better.
  if (resolvedArgs.lossless && resolvedArgs.recompressPng) {
    await runStep("Recompress PNG", () =>
      recompressPngFiles(resolvedArgs.temp, {
        concurrency: resolvedArgs.imageConcurrency,
        skip: preserved,
      })
    );
    reportInfo("🖼️  Recompressed PNG images without changing their pixels");
  } else {
    skipStep("Recompress PNG", "Enable with --recompress-png (lossless preset only).");
  }

  // 6. Optimize SVGs
  await runStep("Optimize SVG", () => optimizeSVGs(resolvedArgs.temp, { skip: preserved }));
  reportInfo("🖼️  Optimized SVG files");

  // 7. Add lazy loading to images
  if (resolvedArgs.lazyLoading) {
    await runStep("Add lazy loading", () => addLazyLoadingToImages(resolvedArgs.temp));
    reportInfo("🖼️  Added lazy loading to images");
  } else {
    skipStep("Add lazy loading", "Disabled by preset/CLI option.");
  }

  // 8. Optional font subsetting in resource-monitored child processes.
  await runStep("Process fonts", () =>
    subsetFonts(resolvedArgs.temp, { enabled: resolvedArgs.fonts })
  );
  reportInfo("🔤 Font processing complete");

  return { success: true, input: resolvedArgs.input, output: resolvedArgs.output };
}
