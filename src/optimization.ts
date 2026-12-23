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
  if (minImageSsim > 0) report.imageQuality = { minSsim: minImageSsim, images: [] };
  let candidateOutput: string | undefined;
  let reportWriteError: unknown;
  const readingOrder: ReadingEntry[] = [];
  let coverId: string | undefined;
  let textBefore: EpubTextSnapshot | undefined;
  let resourcesBefore: Map<string, ResourceSnapshot> | undefined;
  let coverBytes: Map<string, string> | undefined;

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
    candidateOutput = await createCandidateOutputPath(args.output);

    // Step 1: Extract + run every content processor. Skip packaging —
    // repair/author steps still need the temp dir, and the candidate archive
    // is created only once after every transformation is complete.
    reportInfo("\n=== Optimize EPUB ===");
    await processEpubContent(args, {
      runStep: (name, operation) =>
        runReportedStep(
          report,
          name,
          args.strict,
          () =>
            processingOptions.runStep ? processingOptions.runStep(name, operation) : operation(),
          { acceptAdaptations: args.acceptAdaptations }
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
        if (args.reportHtml) resourcesBefore = await snapshotResources(tempDir);
        if (args.preserveCover)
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
    if (args.repair) {
      reportInfo("\n=== XHTML Repair Passes ===");
      await runReportedStep(report, "Repair XHTML", args.strict, () =>
        runFixes({ tempDir: args.temp, strict: args.strict })
      );
    } else {
      recordSkippedStep(report, "Repair XHTML", "Enable with --repair or the author preset.");
    }

    // The optimizing and repair passes must not change what the reader sees.
    // Checked before the author workflow, which edits navigation text on purpose.
    reportInfo("\n=== Validate Text Preservation ===");
    await runReportedStep(report, "Validate text preservation", args.strict, async () => {
      if (!textBefore) {
        throw new Error("Input text was not collected after extraction.");
      }
      assertEpubTextPreserved(textBefore, await collectEpubTextSnapshot(args.temp));
      reportInfo("Document text is unchanged after optimization.");
    });

    // Step 3: Optional author workflow structure updates. These are tailored to
    // this project's Pages/manual-summary publishing flow.
    if (args.authorWorkflow) {
      reportInfo("\n=== Author Workflow Structure Updates ===");
      await runReportedStep(report, "Author workflow", args.strict, async () => {
        const authorConfig = await loadAuthorWorkflowConfig(args.authorConfig);
        coverId = authorConfig.coverSpineId;
        const verifyAuthorText = await prepareAuthorTextCheck(
          args.temp,
          authorConfig,
          args.lang,
          textBefore!
        );
        await runStructureUpdates({
          tempDir: args.temp,
          lang: args.lang,
          strict: args.strict,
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
    await runReportedStep(report, "Validate content integrity", args.strict, async () => {
      const before = report.content?.before;
      if (!before) {
        throw new Error("Input content metrics were not collected after extraction.");
      }
      const finalOrder: ReadingEntry[] = [];
      const after = await collectEpubContentMetrics(args.temp, finalOrder);
      assertReadingOrder(readingOrder, finalOrder, coverId);
      const integrity = compareEpubContentMetrics(before, after);
      report.content = { before, after, integrity };
      assertEpubContentIntegrity(integrity);
      reportInfo("Content counts and internal references passed before/after validation.");
    });

    if (resourcesBefore)
      report.resources = compareResources(resourcesBefore, await snapshotResources(args.temp));

    // Step 4: Build and validate a candidate. The requested output is not
    // touched until EPUBCheck has accepted the candidate.
    reportInfo("\n=== Create Candidate EPUB ===");
    await runReportedStep(report, "Create candidate EPUB", args.strict, () =>
      createEPUBFile({ tempDir: args.temp, output: candidateOutput, sourceEpub: args.input })
    );

    if (coverBytes) {
      const expected = coverBytes;
      reportInfo("\n=== Verify Preserved Cover ===");
      await runReportedStep(report, "Verify preserved cover", args.strict, async () => {
        await assertCoversPreserved(candidateOutput as string, expected);
        reportInfo(`Cover image bytes are unchanged (${expected.size} file(s)).`);
      });
    } else {
      recordSkippedStep(report, "Verify preserved cover", "Enable with --preserve-cover.");
    }

    reportInfo("\n=== Validate Candidate EPUB ===");
    await runReportedStep(report, "Validate candidate EPUB", args.strict, () =>
      validateEPUB({
        output: candidateOutput,
        strict: args.strict,
        timeoutMs: args.validationTimeout,
        onReport: (validation) => {
          report.validation = validation;
        },
      })
    );

    reportInfo("\n=== Publish Validated EPUB ===");
    await runReportedStep(report, "Publish validated EPUB", args.strict, () =>
      commitCandidateOutput(candidateOutput as string, args.output, args.overwrite)
    );
    candidateOutput = undefined;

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

    completePipelineReport(report);
    if (!args.profile && report.durationMs !== undefined)
      reportInfo(`Total time: ${(report.durationMs / 1000).toFixed(2)} s`);
    if (!args.clean) reportInfo(`Temporary files were kept in '${args.temp}'.`);
    reportInfo(`\n✅ Optimized book: ${args.output}\n`);
  } catch (error) {
    await discardCandidateOutput(candidateOutput);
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
