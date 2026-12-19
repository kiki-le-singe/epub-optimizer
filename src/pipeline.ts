#!/usr/bin/env node
import fs from "fs-extra";
import { reportError, reportWarning } from "./utils/diagnostics.js";
import { planStorage, saveStoragePlan, applyStoragePlan } from "./storage.js";
import { runWatch } from "./watch.js";
import { runBatch } from "./batch.js";
import { parseArguments } from "./cli.js";
import { runOptimization } from "./optimization.js";
import { isEntryPoint } from "./scripts/utils.js";
import { installEpubcheck } from "./utils/epubcheck-installer.js";
import { assertValidatorReady, findJavaProblem } from "./utils/validator-setup.js";

const NO_INPUT_MESSAGE = `No EPUB file given.

Usage:   epub-optimizer <book.epub> [options]
Example: epub-optimizer book.epub -o book-optimized.epub

Run epub-optimizer --help to see all options.`;

export async function main(): Promise<void> {
  const args = await parseArguments();
  if (args.installEpubcheck) {
    await installEpubcheck();
    const javaProblem = await findJavaProblem();
    if (javaProblem) reportWarning(javaProblem);
  } else if (args.applyStoragePlan) {
    process.stdout.write(
      JSON.stringify(await applyStoragePlan(args.applyStoragePlan), null, 2) + "\n"
    );
  } else if (args.storage) {
    const plan = await planStorage(args.storage, args.keepRevisions);
    if (args.storagePlan) await saveStoragePlan(plan, args.storagePlan);
    process.stdout.write(JSON.stringify(plan, null, 2) + "\n");
  } else if (args.watch) {
    const controller = new AbortController();
    const stop = () => controller.abort();
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
    try {
      await assertValidatorReady();
      const report = await runWatch(args, { signal: controller.signal });
      if (report.failed) process.exitCode = 1;
    } finally {
      process.off("SIGINT", stop);
      process.off("SIGTERM", stop);
    }
  } else if (args.batch) {
    await assertValidatorReady();
    const report = await runBatch(args);
    if (!report.success) process.exitCode = 1;
  } else {
    // The default file name keeps working when that file exists.
    if (args.defaultInput && !(await fs.pathExists(args.input))) throw new Error(NO_INPUT_MESSAGE);
    await runOptimization(args);
  }
}

if (isEntryPoint(import.meta.url)) {
  main().catch((err) => {
    reportError(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
