import fs from "fs-extra";
import { open } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import pLimit from "p-limit";

const APPLE_DOUBLE = Buffer.from([0x00, 0x05, 0x16, 0x07]);

/**
 * macOS writes "._name" beside a file on drives that cannot hold its attributes, such as exFAT.
 * These files are not part of the book. Their first bytes tell them from a file of the book.
 */
async function isMacCompanion(filePath: string): Promise<boolean> {
  if (!path.basename(filePath).startsWith("._")) return false;
  const handle = await open(filePath, "r");
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(4), 0, 4, 0);
    return bytesRead === 4 && buffer.equals(APPLE_DOUBLE);
  } finally {
    await handle.close();
  }
}

/** Files of a book in a directory and its subdirectories, without those that macOS adds. */
async function collectFiles(
  dir: string,
  shouldInclude: (filePath: string) => boolean
): Promise<string[]> {
  if (!(await fs.pathExists(dir))) {
    return [];
  }

  const out: string[] = [];
  const entries = await fs.readdir(dir, { withFileTypes: true });

  await Promise.all(
    entries.map(async (entry) => {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        out.push(...(await collectFiles(fullPath, shouldInclude)));
      } else if (shouldInclude(fullPath) && !(await isMacCompanion(fullPath))) {
        out.push(fullPath);
      }
    })
  );

  return out;
}

function hasExtension(filePath: string, extensions: ReadonlySet<string>): boolean {
  return extensions.has(path.extname(filePath).toLowerCase());
}

/**
 * Default bound for CPU-bound per-file work (HTML/CSS/JS/SVG minification).
 * Keeps parallel processing from oversubscribing cores on small machines.
 */
export const DEFAULT_FILE_CONCURRENCY = Math.max(1, Math.min(8, os.availableParallelism()));

/**
 * Runs `worker` over `items` with bounded concurrency. Rejects on the first
 * worker rejection (fail-fast for callers that re-throw); workers that catch
 * their own errors keep it lenient.
 */
async function forEachFileLimited<T>(
  items: readonly T[],
  worker: (item: T) => Promise<void>,
  concurrency: number = DEFAULT_FILE_CONCURRENCY
): Promise<void> {
  const limit = pLimit(concurrency);
  await Promise.all(items.map((item) => limit(() => worker(item))));
}

export { collectFiles, hasExtension, forEachFileLimited, isMacCompanion };
