#!/usr/bin/env node
import {
  assertCoversPreserved,
  findDeclaredCovers,
  snapshotCoverBytes,
} from "./utils/epub-cover.js";
import { reportError, reportInfo } from "./utils/diagnostics.js";
import fs from "fs-extra";
import path from "node:path";
import { snapshotResources, compareResources, writeHtmlReport } from "./utils/html-report.js";
import type { ResourceSnapshot } from "./utils/html-report.js";
import { processEpubContent, type ContentProcessingOptions } from "./processors/epub-processor.js";
import { webpSourceBytes } from "./processors/webp-converter.js";
import { reportFileSizeComparison } from "./utils/file-size.js";
import type { Args } from "./types.js";
import { runFixes } from "./scripts/fix/index.js";
import { runStructureUpdates } from "./scripts/ops/update-structure.js";
import { run as createEPUBFile } from "./scripts/create-epub.js";
import { runAsync as validateEPUB } from "./scripts/validate-epub.js";
import { assertValidatorReady } from "./utils/validator-setup.js";
import { removeTempDir, TEMP_DIR_MARKER } from "./utils/temp-dir.js";
import {
  assertDistinctInputOutput,
  assertSafeOutputTarget,
  assertSafeReportPath,
  commitCandidateOutput,
  createCandidateOutputPath,
  discardCandidateOutput,
} from "./utils/output-transaction.js";
import {
  completePipelineReport,
  createPipelineReport,
  printProfile,
  recordSkippedStep,
  runReportedStep,
  writePipelineReport,
} from "./utils/run-report.js";
import {
  assertEpubContentIntegrity,
  assertReadingOrder,
  type ReadingEntry,
  collectEpubContentMetrics,
  compareEpubContentMetrics,
} from "./utils/epub-integrity.js";
import {
  assertEpubTextPreserved,
  collectEpubTextSnapshot,
  type EpubTextSnapshot,
} from "./utils/epub-text.js";
import type { PipelineReport } from "./utils/run-report.js";
import { loadAuthorWorkflowConfig } from "./utils/author-workflow-config.js";
import { prepareAuthorTextCheck } from "./utils/author-text.js";
import { runDoctor } from "./utils/epub-doctor.js";
import { resolvePngBackground } from "./utils/pipeline-options.js";
import { resolveMinImageSsim } from "./utils/image-quality.js";
import {
  describeTargetSize,
  formatMegabytes,
  measureImages,
  resolveTargetSize,
  nextImageLimit,
  type BookVersion,
} from "./utils/target-size.js";

interface BuiltCandidate {
  file: string;
  coverBytes?: Map<string, string>;
}

/**
 * Builds the book with smaller images until it fits, and keeps the version with the largest ones
 * that does, or the lightest version. Each try starts again from the source book: images are never
 * compressed twice. The report describes the kept version, plus the size of every try.
 */
async function buildWithinTarget(
  args: Args,
  targetBytes: number,
  report: PipelineReport,
  build: (run: Args, title?: string) => Promise<BuiltCandidate>,
  discard: (file: string) => Promise<void>
): Promise<BuiltCandidate> {
  const { imageQuality } = report;
  const versions: BookVersion[] = [];
  let kept:
    | {
        built: BuiltCandidate;
        bytes: number;
        maxImageDim: number;
        report: Partial<PipelineReport>;
      }
    | undefined;
  let maxImageDim: number | undefined = args.maxImageDim;
  while (maxImageDim !== undefined) {
    const last = versions.at(-1);
    const larger = last !== undefined && last.maxImageDim > 0 && maxImageDim > last.maxImageDim;
    if (last) {
      reportInfo(
        `\n${formatMegabytes(last.outputBytes)} for ${formatMegabytes(targetBytes)} requested: ` +
          `${larger ? "trying larger images," : "starting again with images"} up to ${maxImageDim} pixels.`
      );
      await removeTempDir(args.temp, { inputPath: args.input, outputPath: args.output });
    }
    report.steps = [];
    if (imageQuality) report.imageQuality = { ...imageQuality, images: [] };
    delete report.adaptations;
    const run: Args = { ...args, maxImageDim, "max-image-dim": maxImageDim };
    let built: BuiltCandidate;
    try {
      built = await build(run, last && (larger ? "Try Larger Images" : "Reduce Images Further"));
    } finally {
      args.temp = run.temp;
    }
    const bytes = (await fs.stat(built.file)).size;
    const fits = bytes <= targetBytes;
    versions.push({
      maxImageDim: run.maxImageDim,
      outputBytes: bytes,
      images:
        fits && !last ? new Map() : await measureImages(args.temp, report.imageQuality?.images),
    });
    // Once a version fits, only larger images are tried.
    if (!kept || fits || (kept.bytes > targetBytes && bytes < kept.bytes)) {
      if (kept) await discard(kept.built.file);
      const { steps, content, resources, imageQuality, adaptations } = report;
      kept = {
        built,
        bytes,
        maxImageDim: run.maxImageDim,
        report: { steps, content, resources, imageQuality, adaptations },
      };
    } else await discard(built.file);
    maxImageDim = nextImageLimit(versions, targetBytes);
  }
  Object.assign(report, kept!.report);
  const reached = kept!.bytes <= targetBytes;
  // Suggest WebP only when these images are a noticeable part of the book.
  const webpSuggested =
    !reached && !args.convertWebp && (await webpSourceBytes(args.temp)) >= kept!.bytes / 10;
  report.targetSize = {
    bytes: targetBytes,
    reached,
    maxImageDim: kept!.maxImageDim,
    attempts: versions.map(({ maxImageDim, outputBytes }) => ({ maxImageDim, outputBytes })),
    ...(webpSuggested ? { webpSuggested } : {}),
  };
  return kept!.built;
}

export async function runOptimization(
  args: Args,
  processingOptions: ContentProcessingOptions & { onReport?: (report: PipelineReport) => void } = {}
): Promise<void> {
  resolvePngBackground(args);
  if (args.reportHtml) {
    assertSafeReportPath(args.reportHtml, args.input, args.output);
    if (args.reportJson) assertDistinctInputOutput(args.reportJson, args.reportHtml);
    if (args.doctor || args.inspect || args.validateOnly)
      throw new Error("HTML reports are available for optimization runs only.");
  }
  if (args.validateOnly && (args.doctor || args.inspect))
    throw new Error("--validate-only cannot be combined with --doctor.");
  if (args.overwrite === false) {
    for (const target of [args.reportJson, args.reportHtml])
      if (target) await assertSafeOutputTarget(target, false);
  }
  if (args.validateOnly) {
    await runValidateOnly(args, processingOptions.onReport);
    return;
  }
  if (args.doctor || args.inspect) {
    if (args.reportJson) {
      assertSafeReportPath(args.reportJson, args.input, args.output);
    }
    await runDoctor({ input: args.input, reportJson: args.reportJson, overwrite: args.overwrite });
    return;
  }

  assertDistinctInputOutput(args.input, args.output);
  await assertSafeOutputTarget(args.output, args.overwrite);
  if (args.reportJson) {
    assertSafeReportPath(args.reportJson, args.input, args.output);
  }
  const report = createPipelineReport({
    input: args.input,
    output: args.output,
    preset: args.preset,
    strict: args.strict,
  });
  const minImageSsim = resolveMinImageSsim(args.minImageSsim);
  const targetBytes = resolveTargetSize(args);
  if (minImageSsim > 0) report.imageQuality = { minSsim: minImageSsim, images: [] };
  // Every candidate not yet published or discarded.
  const candidates = new Set<string>();
  const discard = async (candidate: string) => {
    await discardCandidateOutput(candidate);
    candidates.delete(candidate);
  };
  let reportWriteError: unknown;

  /** Processes the source book from scratch into a new candidate; nothing is published. */
  const buildCandidate = async (run: Args, title = "Optimize EPUB") => {
    const candidate = await createCandidateOutputPath(run.output);
    candidates.add(candidate);
    const readingOrder: ReadingEntry[] = [];
    let coverId: string | undefined;
    let textBefore: EpubTextSnapshot | undefined;
    let resourcesBefore: Map<string, ResourceSnapshot> | undefined;
    let coverBytes: Map<string, string> | undefined;

    // Step 1: Extract + run every content processor. Skip packaging —
    // repair/author steps still need the temp dir, and the candidate archive
    // is created only once after every transformation is complete.
    reportInfo(`\n=== ${title} ===`);
    await processEpubContent(run, {
      runStep: (name, operation) =>
        runReportedStep(
          report,
          name,
          run.strict,
          () =>
            processingOptions.runStep ? processingOptions.runStep(name, operation) : operation(),
          { acceptAdaptations: run.acceptAdaptations }
        ),
      skipStep: (name, reason) => {
        recordSkippedStep(report, name, reason);
        processingOptions.skipStep?.(name, reason);
      },
      onImageQuality: (record) => {
        report.imageQuality?.images.push(record);
        processingOptions.onImageQuality?.(record);
      },
      afterExtract: async (tempDir) => {
        report.content = {
          before: await collectEpubContentMetrics(tempDir, readingOrder),
        };
        textBefore = await collectEpubTextSnapshot(tempDir);
        if (run.reportHtml) resourcesBefore = await snapshotResources(tempDir);
        if (run.preserveCover)
          coverBytes = await snapshotCoverBytes(tempDir, await findDeclaredCovers(tempDir));
        await processingOptions.afterExtract?.(tempDir);
      },
    });

    // Images finish concurrently; sort records so reports are deterministic.
    report.imageQuality?.images.sort((a, b) =>
      a.path === b.path ? a.operation.localeCompare(b.operation) : a.path < b.path ? -1 : 1
    );

    // Step 2: Explicit XHTML repair passes. The author workflow implies repair,
    // while the generic optimizer remains conservative by default.
    if (run.repair) {
      reportInfo("\n=== XHTML Repair Passes ===");
      await runReportedStep(report, "Repair XHTML", run.strict, () =>
        runFixes({ tempDir: run.temp, strict: run.strict })
      );
    } else {
      recordSkippedStep(report, "Repair XHTML", "Enable with --repair or the author preset.");
    }

    // The optimizing and repair passes must not change what the reader sees.
    // Checked before the author workflow, which edits navigation text on purpose.
    reportInfo("\n=== Validate Text Preservation ===");
    await runReportedStep(report, "Validate text preservation", run.strict, async () => {
      if (!textBefore) {
        throw new Error("Input text was not collected after extraction.");
      }
      assertEpubTextPreserved(textBefore, await collectEpubTextSnapshot(run.temp));
      reportInfo("Document text is unchanged after optimization.");
    });

    // Step 3: Optional author workflow structure updates. These are tailored to
    // this project's Pages/manual-summary publishing flow.
    if (run.authorWorkflow) {
      reportInfo("\n=== Author Workflow Structure Updates ===");
      await runReportedStep(report, "Author workflow", run.strict, async () => {
        const authorConfig = await loadAuthorWorkflowConfig(run.authorConfig);
        coverId = authorConfig.coverSpineId;
        const verifyAuthorText = await prepareAuthorTextCheck(
          run.temp,
          authorConfig,
          run.lang,
          textBefore!
        );
        await runStructureUpdates({
          tempDir: run.temp,
          lang: run.lang,
          strict: run.strict,
          authorConfig,
        });
        await verifyAuthorText();
      });
    } else {
      recordSkippedStep(
        report,
        "Author workflow",
        "Enable with --author-workflow or --preset author."
      );
    }

    reportInfo("\n=== Validate Content Integrity ===");
    await runReportedStep(report, "Validate content integrity", run.strict, async () => {
      const before = report.content?.before;
      if (!before) {
        throw new Error("Input content metrics were not collected after extraction.");
      }
      const finalOrder: ReadingEntry[] = [];
      const after = await collectEpubContentMetrics(run.temp, finalOrder);
      assertReadingOrder(readingOrder, finalOrder, coverId);
      const integrity = compareEpubContentMetrics(before, after);
      report.content = { before, after, integrity };
      assertEpubContentIntegrity(integrity);
      reportInfo("Content counts and internal references passed before/after validation.");
    });

    if (resourcesBefore)
      report.resources = compareResources(resourcesBefore, await snapshotResources(run.temp));

    // Step 4: Build a candidate. The requested output is not touched until
    // EPUBCheck has accepted it.
    reportInfo("\n=== Create Candidate EPUB ===");
    await runReportedStep(report, "Create candidate EPUB", run.strict, () =>
      createEPUBFile({ tempDir: run.temp, output: candidate, sourceEpub: run.input })
    );
    return { file: candidate, coverBytes };
  };

  try {
    try {
      await assertValidatorReady();
    } catch (error) {
      report.validation = {
        source: "unavailable",
        exitCode: null,
        messages: [],
        diagnosticsError: error instanceof Error ? error.message : String(error),
      };
      throw error;
    }
    const built =
      targetBytes === undefined
        ? await buildCandidate(args)
        : await buildWithinTarget(args, targetBytes, report, buildCandidate, discard);

    if (built.coverBytes) {
      const expected = built.coverBytes;
      reportInfo("\n=== Verify Preserved Cover ===");
      await runReportedStep(report, "Verify preserved cover", args.strict, async () => {
        await assertCoversPreserved(built.file, expected);
        reportInfo(`Cover image bytes are unchanged (${expected.size} file(s)).`);
      });
    } else {
      recordSkippedStep(report, "Verify preserved cover", "Enable with --preserve-cover.");
    }

    reportInfo("\n=== Validate Candidate EPUB ===");
    await runReportedStep(report, "Validate candidate EPUB", args.strict, () =>
      validateEPUB({
        output: built.file,
        strict: args.strict,
        timeoutMs: args.validationTimeout,
        onReport: (validation) => {
          report.validation = validation;
        },
      })
    );

    reportInfo("\n=== Publish Validated EPUB ===");
    await runReportedStep(report, "Publish validated EPUB", args.strict, () =>
      commitCandidateOutput(built.file, args.output, args.overwrite)
    );
    candidates.delete(built.file);

    // Step 5: Cleanup only after the validated output is safely published.
    if (args.clean) {
      reportInfo("\n=== Cleanup ===");
      const removedTempDir = await runReportedStep(report, "Cleanup", args.strict, () =>
        removeTempDir(args.temp, {
          inputPath: args.input,
          outputPath: args.output,
        })
      );
      reportInfo(`Removed temporary directory: ${removedTempDir}`);
    } else {
      recordSkippedStep(report, "Cleanup", "Temporary files kept for inspection.");
    }

    if (await fs.pathExists(args.output)) {
      await reportFileSizeComparison(args.input, args.output);
      const [inputStats, outputStats] = await Promise.all([
        fs.stat(args.input),
        fs.stat(args.output),
      ]);
      const savedBytes = inputStats.size - outputStats.size;
      report.sizes = {
        inputBytes: inputStats.size,
        outputBytes: outputStats.size,
        savedBytes,
        reductionPercent: (savedBytes / inputStats.size) * 100,
      };
    }

    if (report.targetSize)
      reportInfo(
        `🎯 ${describeTargetSize(report.targetSize)}\n   Target sizes count 1 MB as 1,000,000 bytes.`
      );

    completePipelineReport(report);
    if (!args.profile && report.durationMs !== undefined)
      reportInfo(`Total time: ${(report.durationMs / 1000).toFixed(2)} s`);
    if (!args.clean) {
      const { attempts, maxImageDim } = report.targetSize ?? {};
      const published = attempts?.at(-1)?.maxImageDim === maxImageDim;
      reportInfo(
        `Temporary files were kept in '${args.temp}'.` +
          (published ? "" : " They belong to the last version tried, not to the published one.")
      );
    }
    reportInfo(`\n✅ Optimized book: ${args.output}\n`);
  } catch (error) {
    for (const candidate of candidates) await discardCandidateOutput(candidate);
    completePipelineReport(report, error);
    // The caller reports the thrown error. Nothing is kept when extraction never started.
    if (await fs.pathExists(path.join(args.temp, TEMP_DIR_MARKER))) {
      reportError(`Temporary files were kept in '${args.temp}' for inspection.`);
    }
    throw error;
  } finally {
    report.tempDir = args.temp;
    if (args.reportJson) {
      try {
        await writePipelineReport(report, args.reportJson, args.overwrite);
      } catch (error) {
        reportError(
          `Failed to write JSON report: ${error instanceof Error ? error.message : String(error)}`
        );
        reportWriteError = error;
      }
    }
    if (args.reportHtml) {
      try {
        await writeHtmlReport(report, args.reportHtml, args.overwrite);
      } catch (error) {
        reportError(
          `Failed to write HTML report: ${error instanceof Error ? error.message : String(error)}`
        );
        reportWriteError ??= error;
      }
    }
    processingOptions.onReport?.(report);
    if (args.profile) {
      printProfile(report);
    }
  }

  if (reportWriteError !== undefined) {
    throw reportWriteError;
  }
}

/** Check the input EPUB with EPUBCheck; nothing is extracted, optimized or published. */
async function runValidateOnly(
  args: Args,
  onReport?: (report: PipelineReport) => void
): Promise<void> {
  if (args.reportJson) assertSafeReportPath(args.reportJson, args.input, args.input);
  const report: PipelineReport = {
    mode: "validate-only",
    ...createPipelineReport({
      input: args.input,
      output: args.input,
      preset: args.preset,
      strict: args.strict,
    }),
  };
  let reportWriteError: unknown;
  try {
    await runReportedStep(report, "Validate EPUB", args.strict, async () => {
      if (!(await fs.pathExists(args.input)))
        throw new Error(`Input file not found: ${args.input}`);
      if (!(await fs.stat(args.input)).isFile())
        throw new Error(`Input path must point to a regular file: ${args.input}`);
      await assertValidatorReady();
      await validateEPUB({
        output: args.input,
        strict: args.strict,
        timeoutMs: args.validationTimeout,
        onReport: (validation) => {
          report.validation = validation;
        },
      });
    });
    completePipelineReport(report);
    reportInfo(`\n✅ EPUBCheck accepted: ${args.input}\n`);
  } catch (error) {
    completePipelineReport(report, error);
    throw error;
  } finally {
    if (args.reportJson) {
      try {
        await writePipelineReport(report, args.reportJson, args.overwrite);
      } catch (error) {
        reportError(
          `Failed to write JSON report: ${error instanceof Error ? error.message : String(error)}`
        );
        reportWriteError = error;
      }
    }
    onReport?.(report);
    if (args.profile) printProfile(report);
  }
  if (reportWriteError) throw reportWriteError;
}
