import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import unzipper from "unzipper";
import { reportInfo } from "./diagnostics.js";
import { findPackageRoot } from "./package-root.js";

const MAX_DOWNLOAD_BYTES = 100 * 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 5 * 60_000;
const DOWNLOAD_ATTEMPTS = 3;

export interface EpubcheckRelease {
  version: string;
  sha256: string;
}

export interface InstallOptions {
  packageRoot?: string;
  download?: (url: string) => Promise<Buffer>;
}

/** The shell installer stays the single source of the pinned version and checksum. */
export async function readPinnedEpubcheck(packageRoot: string): Promise<EpubcheckRelease> {
  const script = await fs.readFile(
    path.join(packageRoot, "scripts", "install-epubcheck.sh"),
    "utf8"
  );
  const version = script.match(/^EPUBCHECK_VERSION="(\d+(?:\.\d+)+)"$/m)?.[1];
  const sha256 = script.match(/^EPUBCHECK_SHA256="([0-9a-f]{64})"$/m)?.[1];
  if (!version || !sha256)
    throw new Error("scripts/install-epubcheck.sh has no pinned EPUBCheck version and checksum.");
  return { version, sha256 };
}

async function downloadOnce(url: string): Promise<Buffer> {
  const response = await fetch(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
  if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > MAX_DOWNLOAD_BYTES) throw new Error("the download is larger than expected");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function downloadWithRetries(url: string): Promise<Buffer> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await downloadOnce(url);
    } catch (error) {
      if (attempt >= DOWNLOAD_ATTEMPTS) {
        const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
        throw new Error(
          `Could not download ${url}: ${cause instanceof Error ? cause.message : String(cause)}`,
          { cause: error }
        );
      }
      await delay(attempt * 1000);
    }
  }
}

/** Extract the single top-level folder of the verified archive into `directory`. */
async function extractRelease(archive: Buffer, folder: string, directory: string): Promise<void> {
  const zip = await unzipper.Open.buffer(archive);
  for (const entry of zip.files) {
    const target = path.resolve(directory, entry.path);
    const relative = path.relative(directory, target);
    if (relative !== folder && !relative.startsWith(folder + path.sep))
      throw new Error(`Refusing unexpected EPUBCheck archive entry: ${entry.path}`);
    if (entry.type === "Directory") {
      await fs.mkdir(target, { recursive: true });
      continue;
    }
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, await entry.buffer(), { flag: "wx" });
  }
  await fs.access(path.join(directory, folder, "epubcheck.jar"));
}

/** Return whether an earlier installation exists; refuse to replace anything else. */
async function hasReplaceableInstallation(target: string): Promise<boolean> {
  let stats;
  try {
    stats = await fs.lstat(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
  if (stats.isDirectory()) {
    const names = await fs.readdir(target);
    if (names.length === 0 || names.includes("epubcheck.jar")) return true;
  }
  throw new Error(`Refusing to replace ${target}: it is not an EPUBCheck installation.`);
}

/**
 * Download the pinned EPUBCheck, verify its checksum and install it where the
 * CLI looks by default. An existing installation is replaced only once the new
 * one is complete.
 */
export async function installEpubcheck(options: InstallOptions = {}): Promise<string> {
  if (process.env.EPUBCHECK_PATH !== undefined)
    throw new Error(
      `EPUBCHECK_PATH is set to "${process.env.EPUBCHECK_PATH}", so an installed EPUBCheck would not be used. Unset it, then run --install-epubcheck again.`
    );
  const packageRoot = options.packageRoot ?? findPackageRoot(import.meta.url);
  const target = path.join(packageRoot, "epubcheck");
  const { version, sha256 } = await readPinnedEpubcheck(packageRoot);
  const replace = await hasReplaceableInstallation(target);

  let staging: string;
  try {
    staging = await fs.mkdtemp(path.join(packageRoot, ".epubcheck-install-"));
  } catch (error) {
    throw new Error(
      `Cannot write to ${packageRoot}: ${error instanceof Error ? error.message : String(error)}. Install epub-optimizer in a directory you own, or set EPUBCHECK_PATH to an existing epubcheck.jar.`,
      { cause: error }
    );
  }
  try {
    reportInfo(`Downloading EPUBCheck ${version}...`);
    const folder = `epubcheck-${version}`;
    const archive = await (options.download ?? downloadWithRetries)(
      `https://github.com/w3c/epubcheck/releases/download/v${version}/${folder}.zip`
    );
    const actual = createHash("sha256").update(archive).digest("hex");
    if (actual !== sha256)
      throw new Error(
        `EPUBCheck ${version} checksum mismatch: expected ${sha256}, received ${actual}. Nothing was installed.`
      );
    await extractRelease(archive, folder, staging);

    const previous = path.join(staging, "previous");
    if (replace) await fs.rename(target, previous);
    try {
      await fs.rename(path.join(staging, folder), target);
    } catch (error) {
      if (replace) await fs.rename(previous, target);
      throw error;
    }
  } finally {
    await fs.rm(staging, { recursive: true, force: true });
  }
  reportInfo(`EPUBCheck ${version} installed in ${target}`);
  return path.join(target, "epubcheck.jar");
}
