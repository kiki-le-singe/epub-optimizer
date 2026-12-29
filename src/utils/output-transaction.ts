import { randomUUID } from "node:crypto";
import fs from "fs-extra";
import path from "node:path";

function normalizeComparisonPath(filePath: string): string {
  const normalized = path.normalize(filePath);
  return process.platform === "darwin" || process.platform === "win32"
    ? normalized.toLowerCase()
    : normalized;
}

function canonicalize(filePath: string): string {
  const suffix: string[] = [];
  let current = path.resolve(filePath);

  while (true) {
    try {
      return normalizeComparisonPath(path.join(fs.realpathSync(current), ...suffix));
    } catch {
      const parent = path.dirname(current);
      if (parent === current) {
        return normalizeComparisonPath(path.resolve(filePath));
      }
      suffix.unshift(path.basename(current));
      current = parent;
    }
  }
}

function isSamePathOrFile(firstPath: string, secondPath: string): boolean {
  if (canonicalize(firstPath) === canonicalize(secondPath)) {
    return true;
  }

  try {
    const firstStats = fs.statSync(firstPath);
    const secondStats = fs.statSync(secondPath);
    return firstStats.dev === secondStats.dev && firstStats.ino === secondStats.ino;
  } catch {
    return false;
  }
}

type WorkingFile = "candidate" | "backup";
const workingPrefix = (outputPath: string, kind: WorkingFile): string =>
  `.${path.basename(outputPath, path.extname(outputPath))}.${kind}-`;

let workingFiles = 0;
function uniqueSiblingPath(outputPath: string, kind: WorkingFile): string {
  const absoluteOutput = path.resolve(outputPath);
  // The local interface names its runs, to recognize their files if it has to kill them.
  const run = process.env.EPUB_OPTIMIZER_RUN_ID;
  const id = run && /^[0-9a-f-]{36}$/.test(run) ? `${run}-${++workingFiles}` : randomUUID();
  return path.join(
    path.dirname(absoluteOutput),
    workingPrefix(absoluteOutput, kind) + id + path.extname(absoluteOutput)
  );
}

/**
 * Removes what a killed run left beside its output, and puts back a previous output that it was
 * replacing. Files of other runs do not carry its identifier, so they are never touched.
 */
export async function cleanInterruptedOutput(outputPath: string, runId: string): Promise<void> {
  const output = path.resolve(outputPath);
  const directory = path.dirname(output);
  const names = await fs.readdir(directory).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  const left = (kind: WorkingFile) =>
    names
      .filter((name) => name.startsWith(`${workingPrefix(output, kind)}${runId}-`))
      .map((name) => path.join(directory, name));
  for (const backup of left("backup"))
    if (await fs.pathExists(output)) await fs.remove(backup);
    else await fs.rename(backup, output);
  for (const candidate of left("candidate")) await fs.remove(candidate);
}

export function assertDistinctInputOutput(inputPath: string, outputPath: string): void {
  if (isSamePathOrFile(inputPath, outputPath)) {
    throw new Error(
      "Input and output paths must be different. Use a separate output file to protect the original EPUB."
    );
  }
}

export function assertSafeReportPath(
  reportPath: string,
  inputPath: string,
  outputPath: string
): void {
  if (isSamePathOrFile(reportPath, inputPath) || isSamePathOrFile(reportPath, outputPath)) {
    throw new Error("JSON report path must be different from the input and output EPUB paths.");
  }

  try {
    const stats = fs.lstatSync(reportPath);
    if (!stats.isFile()) {
      throw new Error(
        `JSON report path must be a regular file or not exist; refusing unsafe target: ${path.resolve(reportPath)}`
      );
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw error;
    }
  }
}

export async function assertSafeOutputTarget(outputPath: string, overwrite = true): Promise<void> {
  try {
    const stats = await fs.lstat(outputPath);
    if (!overwrite)
      throw new Error("Output already exists (--no-overwrite): " + path.resolve(outputPath));
    if (!stats.isFile()) {
      throw new Error(
        `Output path must be a regular file or not exist; refusing unsafe target: ${path.resolve(outputPath)}`
      );
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw error;
    }
  }
}

export async function createCandidateOutputPath(outputPath: string): Promise<string> {
  const candidatePath = uniqueSiblingPath(outputPath, "candidate");
  await fs.ensureDir(path.dirname(candidatePath));
  return candidatePath;
}

export async function discardCandidateOutput(candidatePath: string | undefined): Promise<void> {
  if (candidatePath) {
    await fs.remove(candidatePath);
  }
}

export async function commitCandidateOutput(
  candidatePath: string,
  outputPath: string,
  overwrite = true
): Promise<void> {
  const absoluteCandidate = path.resolve(candidatePath);
  const absoluteOutput = path.resolve(outputPath);
  if (!overwrite) {
    // link creates the destination atomically or fails, even if another writer
    // wins after validation. Never fall back to a replacing rename.
    try {
      await fs.link(absoluteCandidate, absoluteOutput);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOTSUP" || code === "EOPNOTSUPP")
        throw new Error(
          "--no-overwrite requires hard links, which this filesystem does not support (for example, exFAT). Choose a destination on a filesystem that supports hard links. No output was replaced.",
          { cause: error }
        );
      if (code === "EEXIST")
        throw new Error("Output already exists (--no-overwrite): " + absoluteOutput, {
          cause: error,
        });
      throw error;
    }
    await fs.unlink(absoluteCandidate);
    return;
  }
  const backupPath = uniqueSiblingPath(absoluteOutput, "backup");
  await assertSafeOutputTarget(absoluteOutput);
  const hadPreviousOutput = await fs.pathExists(absoluteOutput);

  if (!(await fs.pathExists(absoluteCandidate))) {
    throw new Error(`Validated candidate output does not exist: ${absoluteCandidate}`);
  }

  try {
    if (hadPreviousOutput) {
      await fs.rename(absoluteOutput, backupPath);
    }
    await fs.rename(absoluteCandidate, absoluteOutput);
    await fs.remove(backupPath);
  } catch (error) {
    if (hadPreviousOutput && (await fs.pathExists(backupPath))) {
      await fs.remove(absoluteOutput);
      await fs.rename(backupPath, absoluteOutput);
    }
    throw new Error(
      `Failed to publish validated EPUB: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error }
    );
  }
}

/** Reject aliases and file/parent collisions across a complete batch plan. */
export function assertDistinctPathSet(paths: readonly string[]): void {
  const canonical = new Set<string>();
  const identities = new Set<string>();
  for (const file of paths) {
    const normalized = canonicalize(file);
    if (canonical.has(normalized)) throw new Error(`Batch paths must be distinct: ${file}`);
    canonical.add(normalized);
    let stats;
    try {
      stats = fs.statSync(file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    if (stats) {
      const identity = `${stats.dev}:${stats.ino}`;
      if (identities.has(identity)) throw new Error(`Batch paths alias the same file: ${file}`);
      identities.add(identity);
    }
  }
  for (const file of canonical) {
    let parent = path.dirname(file);
    while (parent !== path.dirname(parent)) {
      if (canonical.has(parent))
        throw new Error(`Batch file target is also a parent directory: ${parent}`);
      parent = path.dirname(parent);
    }
  }
}
