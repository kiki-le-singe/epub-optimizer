import fs from "node:fs";
import path from "node:path";
import config from "./config.js";
import { runBufferedProcess } from "./buffered-process.js";

const INSTALL_COMMAND = "npx epub-optimizer --install-epubcheck";
const JAVA_CHECK_TIMEOUT_MS = 30_000;

/** Java does not disappear during a run: check it once for a batch or a watcher. */
let javaReady = false;

function findEpubcheckProblem(): string | undefined {
  const jar = path.resolve(config.epubcheckPath);
  try {
    if (fs.statSync(jar).isFile()) return undefined;
  } catch {
    // Reported below with the way to fix it.
  }
  return process.env.EPUBCHECK_PATH === undefined
    ? `EPUBCheck is not installed. Install it with "${INSTALL_COMMAND}", or set EPUBCHECK_PATH to an existing epubcheck.jar.`
    : `EPUBCheck was not found at ${jar}. Correct EPUBCHECK_PATH, or unset it and run "${INSTALL_COMMAND}".`;
}

/** Explain how to install Java, or return undefined when it can run. */
export async function findJavaProblem(): Promise<string | undefined> {
  if (javaReady) return undefined;
  const result = await runBufferedProcess("java", ["-version"], JAVA_CHECK_TIMEOUT_MS);
  // A slow or noisy Java is still installed; the validation deadline applies later.
  const code = (result.error as NodeJS.ErrnoException | undefined)?.code;
  if (result.status === 0 || code === "ETIMEDOUT" || code === "ENOBUFS") {
    javaReady = true;
    return undefined;
  }
  // macOS ships a `java` command that only fails when no runtime is installed.
  return `Java was not found. EPUBCheck needs Java 17 or newer: install it, for example from https://adoptium.net, then check that "java -version" works.`;
}

/**
 * Every optimized EPUB must pass EPUBCheck before it is published, so stop
 * before the work starts when the validator cannot run.
 */
export async function assertValidatorReady(): Promise<void> {
  const problems = [findEpubcheckProblem(), await findJavaProblem()].filter(Boolean);
  if (problems.length > 0) throw new Error(problems.join("\n"));
}
