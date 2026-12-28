import { parseArguments } from "./cli.js";
import { runOptimization } from "./optimization.js";
import { processEpubContent, type ContentProcessingOptions } from "./processors/epub-processor.js";
import type { Args } from "./types.js";

export {
  runWatch,
  type WatchOptions,
  type WatchProgress,
  type WatchReport,
  type WatchSignal,
} from "./watch.js";
export { planStorage, saveStoragePlan, applyStoragePlan } from "./storage.js";
export type { StoragePlan, StorageRevision } from "./storage.js";
export { runBatch, type BatchOptions, type BatchProgress, type BatchReport } from "./batch.js";
export type { BatchItem } from "./batch.js";
export type { Args, Preset } from "./types.js";
export type { ContentProcessingOptions } from "./processors/epub-processor.js";
export type { PipelineReport, StepReport, StepStatus } from "./utils/run-report.js";
export type { ImageQualityOutcome, ImageQualityRecord } from "./utils/image-quality-record.js";
export type { EpubCheckReport } from "./utils/epubcheck-report.js";
export { reportWarning, reportError } from "./utils/diagnostics.js";

export { formatFileSize, reportFileSizeComparison } from "./utils/file-size.js";

export interface OptimizeOptions extends ContentProcessingOptions {
  /** Prepare extracted content only; never create or replace the output EPUB. */
  skipPackaging?: boolean;
}

/** Optimize, validate and publish through the same pipeline as the CLI. */
export async function optimizeEPUB(
  args?: Args,
  options: OptimizeOptions = {}
): Promise<{ success: boolean; input: string; output: string }> {
  // Keep the caller's options intact when feature detection adjusts processing.
  const resolvedArgs = { ...(args ?? (await parseArguments())) };
  if (resolvedArgs.storage || resolvedArgs.applyStoragePlan)
    throw new Error("Use storage maintenance functions for storage operations.");
  if (resolvedArgs.watch) throw new Error("Use runWatch(args, options) for watch optimization.");
  if (resolvedArgs.batch) throw new Error("Use runBatch(args) for batch optimization.");
  if (options.skipPackaging) {
    return processEpubContent(resolvedArgs, options);
  }
  await runOptimization(resolvedArgs, options);
  return { success: true, input: resolvedArgs.input, output: resolvedArgs.output };
}
