import pLimit from "p-limit";
import { reportError, reportInfo } from "./utils/diagnostics.js";
import fs from "fs-extra";
import path from "node:path";
import os from "node:os";
import { randomUUID } from "node:crypto";
import type { Args } from "./types.js";
import {
  assertDistinctInputOutput,
  assertDistinctPathSet,
  assertSafeOutputTarget,
} from "./utils/output-transaction.js";
import { escapeHtml, formatSizeChange, htmlDocument } from "./utils/html-report.js";
import type { PipelineReport } from "./utils/run-report.js";
import { resolvePngBackground } from "./utils/pipeline-options.js";

export interface BatchItem {
  input: string;
  output: string;
  reportJson: string;
  reportHtml?: string;
  success: boolean;
  outputPublished: boolean;
  error?: string;
  sizes?: PipelineReport["sizes"];
}
export interface BatchReport {
  inputDirectory: string;
  outputDirectory: string;
  startedAt: string;
  completedAt?: string;
  success: boolean;
  total: number;
  succeeded: number;
  failed: number;
  books: BatchItem[];
}
/** What happens to a book, when it starts and when it ends. */
export interface BatchProgress {
  /** File name of the book in the input directory. */
  name: string;
  state: "running" | "success" | "failed";
  /** The result was written, even when a later step failed. */
  outputPublished?: boolean;
  sizes?: PipelineReport["sizes"];
  error?: string;
}
export interface BatchOptions {
  onBook?: (progress: BatchProgress) => void;
  /**
   * An `AbortSignal`, described here so that users of the package need no other types. Once aborted,
   * no other book starts and the batch rejects with the reason, without a summary.
   */
  signal?: { readonly aborted: boolean; throwIfAborted: () => void };
  /** Replaces the optimization of a book in this process, which is the default. */
  runBook?: (
    book: Args,
    options: { onReport: (report: PipelineReport) => void }
  ) => Promise<unknown>;
}
interface BatchPlan {
  inputDirectory: string;
  outputDirectory: string;
  reportJson: string;
  reportHtml?: string;
  books: Array<Omit<BatchItem, "success" | "outputPublished">>;
}

export async function planBatch(args: Args): Promise<BatchPlan> {
  resolvePngBackground(args);
  if (!Number.isSafeInteger(args.jobs ?? 1) || (args.jobs ?? 1) < 1 || (args.jobs ?? 1) > 4)
    throw new Error("Batch jobs must be an integer between 1 and 4.");
  if (args.storage || args.applyStoragePlan)
    throw new Error("Storage cannot be combined with batch optimization.");
  if (!args.batch || !args.outputDir)
    throw new Error("Batch processing requires --batch and --output-dir.");
  if (args.watch) throw new Error("Batch cannot be combined with watch mode.");
  if (args.doctor || args.inspect) throw new Error("Batch processing supports optimization only.");
  const inputDirectory = path.resolve(args.batch),
    outputDirectory = path.resolve(args.outputDir);
  if (!(await fs.lstat(inputDirectory)).isDirectory())
    throw new Error("Batch input must be a real directory, not a symbolic link.");
  assertDistinctInputOutput(inputDirectory, outputDirectory);
  try {
    if (!(await fs.lstat(outputDirectory)).isDirectory())
      throw new Error("Batch output must be a real directory, not a symbolic link.");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const entries = await fs.readdir(inputDirectory, { withFileTypes: true });
  const inputs: string[] = [];
  for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    // macOS adds "._" companions to files on external drives: they are not books.
    if (!/\.epub$/i.test(entry.name) || entry.name.startsWith("._")) continue;
    if (entry.isSymbolicLink())
      throw new Error(`Refusing symbolic-link batch input: ${entry.name}`);
    if (entry.isFile()) inputs.push(path.join(inputDirectory, entry.name));
  }
  if (inputs.length === 0)
    throw new Error("No regular EPUB files found in the batch input directory.");
  const reportJson = path.resolve(
    args.reportJson ?? path.join(outputDirectory, "batch-report.json")
  );
  const reportHtml = args.reportHtml ? path.resolve(args.reportHtml) : undefined;
  const books = inputs.map((input) => {
    const stem = path.basename(input, path.extname(input));
    return {
      input,
      output: path.join(outputDirectory, `${stem}-optimized.epub`),
      reportJson: path.join(outputDirectory, "reports", `${stem}.json`),
      reportHtml: reportHtml ? path.join(outputDirectory, "reports", `${stem}.html`) : undefined,
    };
  });
  const paths = [
    ...inputs,
    reportJson,
    ...(reportHtml ? [reportHtml] : []),
    ...books.flatMap((book) => [
      book.output,
      book.reportJson,
      ...(book.reportHtml ? [book.reportHtml] : []),
    ]),
  ];
  assertDistinctPathSet(paths);
  // Validate the whole plan before creating directories, reports or outputs.
  for (const target of paths.slice(inputs.length))
    await assertSafeOutputTarget(target, args.overwrite);
  return { inputDirectory, outputDirectory, reportJson, reportHtml, books };
}

export function renderBatchReport(report: BatchReport): string {
  const e = escapeHtml;
  return htmlDocument(
    "EPUB batch report",
    `<header><p>EPUB Optimizer · batch</p><h1>Batch optimization report</h1><p>${e(report.inputDirectory)}</p></header><div class="cards"><div class="card">Books<strong>${report.total}</strong></div><div class="card">Completed<strong class="success">${report.succeeded}</strong></div><div class="card">Failed<strong class="failed">${report.failed}</strong></div></div><p>Started: ${e(report.startedAt)} · Completed: ${e(report.completedAt ?? "In progress")}</p><p>Output directory: <code>${e(report.outputDirectory)}</code></p><div class="table"><table><thead><tr><th>Book</th><th>Run result</th><th>Output published</th><th>Size change</th><th>Diagnostic</th></tr></thead><tbody>${report.books.map((book) => `<tr><td>${e(path.basename(book.input))}</td><td class="${book.success ? "success" : "failed"}">${book.success ? "completed" : "failed"}</td><td>${book.outputPublished ? "yes" : "no"}</td><td>${book.sizes ? formatSizeChange(book.sizes.reductionPercent) : "—"}</td><td>${e(book.error ?? "—")}<br>JSON: <code>${e(book.reportJson)}</code>${book.reportHtml ? `<br>HTML: <code>${e(book.reportHtml)}</code>` : ""}</td></tr>`).join("")}</tbody></table></div><p>Books use bounded concurrency (one by default); rows retain input order. A failed run can still have published a validated output when a later cleanup or report operation failed; check the per-book report.</p>`
  );
}

export async function runBatch(args: Args, options: BatchOptions = {}): Promise<BatchReport> {
  const plan = await planBatch(args);
  // Loaded on demand: the local interface runs each book in a process of its own.
  const runBook = options.runBook ?? (await import("./optimization.js")).runOptimization;
  const report: BatchReport = {
    inputDirectory: plan.inputDirectory,
    outputDirectory: plan.outputDirectory,
    startedAt: new Date().toISOString(),
    success: false,
    total: plan.books.length,
    succeeded: 0,
    failed: 0,
    books: [],
  };
  await fs.ensureDir(plan.outputDirectory);
  const limit = pLimit(args.jobs ?? 1);
  const books = await Promise.all(
    plan.books.map((book, index) =>
      limit(async () => {
        if (options.signal?.aborted) return;
        reportInfo(
          `\n=== Batch book ${index + 1}/${plan.books.length}: ${path.basename(book.input)} ===`
        );
        const item: BatchItem = { ...book, success: false, outputPublished: false };
        const name = path.basename(book.input);
        options.onBook?.({ name, state: "running" });
        let detail: PipelineReport | undefined;
        try {
          await runBook(
            {
              ...args,
              batch: undefined,
              outputDir: undefined,
              input: book.input,
              output: book.output,
              reportJson: book.reportJson,
              reportHtml: book.reportHtml,
              temp: path.join(os.tmpdir(), `epub-batch-${randomUUID()}`),
            },
            {
              onReport: (current) => {
                detail = current;
              },
            }
          );
          item.success = true;
        } catch (error) {
          item.error = error instanceof Error ? error.message : String(error);
          reportError(`Batch book failed: ${path.basename(book.input)}: ${item.error}`);
        }
        // Use the in-memory report from this invocation, never a stale file or old output.
        item.outputPublished =
          detail?.steps.some(
            (step) => step.name === "Publish validated EPUB" && step.status === "success"
          ) ?? false;
        item.sizes = detail?.sizes;
        if (item.success) report.succeeded++;
        else report.failed++;
        options.onBook?.({
          name,
          state: item.success ? "success" : "failed",
          outputPublished: item.outputPublished,
          sizes: item.sizes,
          error: item.error,
        });
        return item;
      })
    )
  );
  // The books that were running have ended: nothing writes in the output directory any more.
  options.signal?.throwIfAborted();
  report.books = books.filter((book) => book !== undefined);
  report.completedAt = new Date().toISOString();
  report.success = report.failed === 0;
  await fs.ensureDir(path.dirname(plan.reportJson));
  const flag = args.overwrite === false ? "wx" : "w";
  await fs.writeJson(plan.reportJson, report, { spaces: 2, flag });
  if (plan.reportHtml) {
    await fs.ensureDir(path.dirname(plan.reportHtml));
    await fs.writeFile(plan.reportHtml, renderBatchReport(report), { encoding: "utf8", flag });
  }
  reportInfo(
    `Batch complete: ${report.succeeded}/${report.total} succeeded, ${report.failed} failed. Report: ${plan.reportJson}`
  );
  return report;
}
