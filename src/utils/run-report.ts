import { collectDiagnostics, reportInfo, type Adaptation } from "./diagnostics.js";
import fs from "fs-extra";
import path from "node:path";
import type { ResourceChange } from "./html-report.js";
import type { EpubCheckReport } from "./epubcheck-report.js";
import type { Preset } from "../types.js";
import type { EpubContentMetrics, EpubIntegrityComparison } from "./epub-integrity.js";
import type { ImageQualityRecord } from "./image-quality-record.js";
import type { TargetSizeReport } from "./target-size.js";

export type StepStatus = "success" | "skipped" | "failed";

export interface StepReport {
  name: string;
  status: StepStatus;
  durationMs: number;
  messages: string[];
  error?: string;
}

export interface PipelineReport {
  /** Present for `--validate-only` runs, where `output` is the validated input. */
  mode?: "validate-only";
  input: string;
  output: string;
  preset: Preset;
  strict: boolean;
  success: boolean;
  startedAt: string;
  tempDir?: string;
  completedAt?: string;
  durationMs?: number;
  error?: string;
  sizes?: {
    inputBytes: number;
    outputBytes: number;
    savedBytes: number;
    reductionPercent: number;
  };
  content?: {
    before?: EpubContentMetrics;
    after?: EpubContentMetrics;
    integrity?: EpubIntegrityComparison;
  };
  resources?: ResourceChange[];
  /** SSIM of lossy image re-encodes, sorted by path; absent when the guard is disabled. */
  imageQuality?: { minSsim: number; images: ImageQualityRecord[] };
  validation?: EpubCheckReport;
  /** Present when a target size was requested. */
  targetSize?: TargetSizeReport;
  /** What was left alone to protect a special book; absent when nothing was. */
  adaptations?: Adaptation[];
  steps: StepReport[];
}

export function createPipelineReport(options: {
  input: string;
  output: string;
  preset: Preset;
  strict: boolean;
}): PipelineReport {
  return {
    ...options,
    success: false,
    startedAt: new Date().toISOString(),
    steps: [],
  };
}

export function recordSkippedStep(report: PipelineReport, name: string, reason: string): void {
  report.steps.push({
    name,
    status: "skipped",
    durationMs: 0,
    messages: [reason],
  });
}

const LISTED_MESSAGES = 3;

/** Names what strict mode refused: callers often show only this error, not the step log. */
function strictRejection(messages: string[]): string {
  const listed = messages.slice(0, LISTED_MESSAGES).map((message) => {
    const text = [...message.replace(/^(?:\u26a0\ufe0f?\s*)+/u, "").replace(/\s+/g, " ")];
    return `- ${text.length > 300 ? `${text.slice(0, 300).join("")}…` : text.join("").trim()}`;
  });
  const more = messages.length - listed.length;
  return [
    `Strict mode rejected ${messages.length} warning/error message(s):`,
    ...listed,
    ...(more > 0 ? [`- and ${more} more`] : []),
  ].join("\n");
}

export async function runReportedStep<T>(
  report: PipelineReport,
  name: string,
  strict: boolean,
  operation: () => Promise<T> | T,
  options: { acceptAdaptations?: boolean } = {}
): Promise<T> {
  const startedAt = performance.now();
  const messages: string[] = [];
  const refused: string[] = [];
  try {
    const result = await collectDiagnostics(operation, (diagnostic) => {
      const { message, adaptation } = diagnostic;
      messages.push(message);
      if (!adaptation || !options.acceptAdaptations) refused.push(message);
      if (adaptation && !report.adaptations?.includes(adaptation))
        report.adaptations = [...(report.adaptations ?? []), adaptation];
    });
    if (strict && refused.length > 0) {
      throw new Error(strictRejection(refused));
    }
    report.steps.push({
      name,
      status: "success",
      durationMs: performance.now() - startedAt,
      messages,
    });
    return result;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    report.steps.push({
      name,
      status: "failed",
      durationMs: performance.now() - startedAt,
      messages,
      error: message,
    });
    throw error;
  }
}

export function completePipelineReport(report: PipelineReport, error?: unknown): void {
  const completedAt = new Date();
  report.completedAt = completedAt.toISOString();
  report.durationMs = completedAt.getTime() - new Date(report.startedAt).getTime();
  report.success = error === undefined;
  if (error !== undefined) {
    report.error = error instanceof Error ? error.message : String(error);
  }
}

export async function writePipelineReport(
  report: PipelineReport,
  reportPath: string,
  overwrite = true
): Promise<void> {
  const absolutePath = path.resolve(reportPath);
  await fs.ensureDir(path.dirname(absolutePath));
  await fs.writeJson(absolutePath, report, { spaces: 2, flag: overwrite ? "w" : "wx" });
  reportInfo(`Wrote JSON report: ${absolutePath}`);
}

export function printProfile(report: PipelineReport): void {
  reportInfo("\n=== Profile ===");
  for (const step of report.steps) {
    reportInfo(`${step.name}: ${step.status} (${step.durationMs.toFixed(0)} ms)`);
  }
  reportInfo(`Total: ${(report.durationMs ?? 0).toFixed(0)} ms`);
}
