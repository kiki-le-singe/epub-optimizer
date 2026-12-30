import { spawn, spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { StringDecoder } from "node:string_decoder";
import type { Preset } from "../types.js";
import { AUTHOR_CONFIG_FILE, optionArguments, type UiOptions } from "./options.js";
import type { UiKey } from "./translations.js";

export interface PipelineProcess {
  /** Resolves once the process and its descendants are gone; `reason` tells why it was stopped. */
  ended: Promise<{ code: number | null; reason?: UiKey }>;
  stop: (reason: UiKey) => Promise<void>;
}

/** How this copy of the interface runs the command line. */
export interface RunSettings {
  pipelinePath?: string;
  /** Images of a book processed at the same time, unless the user chooses; 1 by default. */
  imageConcurrency?: number;
  /** Receives the end of every process that starts. */
  onProcess?: (ended: Promise<unknown>) => void;
}

/** Command-line arguments that apply the choices of the page to a book. */
export function optimizationArguments(
  /** Private directory of the run, where the process starts. */
  directory: string,
  options: { preset: Preset; keptDirectory?: string } & Partial<UiOptions>,
  imageConcurrency = 1
): string[] {
  const { authorConfig, concurrency = imageConcurrency, keptDirectory } = options;
  if (authorConfig !== undefined)
    writeFileSync(path.join(directory, AUTHOR_CONFIG_FILE), authorConfig, {
      flag: "wx",
      mode: 0o600,
    });
  return [
    ...["--preset", options.preset],
    ...(options.warnings ? [] : ["--strict"]),
    "--accept-adaptations",
    ...(keptDirectory ? ["--temp", keptDirectory] : ["--clean"]),
    ...optionArguments({ ...options, concurrency, keepFiles: keptDirectory !== undefined }),
  ];
}

/** Isolates the existing CLI and its Java/font children from the HTTP event loop. */
export function startPipeline(options: {
  /** Private directory where the process starts and keeps its temporary files. */
  directory: string;
  args: readonly string[];
  onStage?: (name: string) => void;
  /** Marks the working files that the process writes beside its output. */
  runId?: string;
  pipelinePath?: string;
  onProcess?: RunSettings["onProcess"];
  timeoutMs: number;
  killGraceMs?: number;
}): PipelineProcess {
  const env: NodeJS.ProcessEnv = {};
  for (const key of [
    "PATH",
    "SystemRoot",
    "WINDIR",
    "JAVA_HOME",
    "EPUBCHECK_PATH",
    "LANG",
    "LC_ALL",
  ])
    if (process.env[key] !== undefined) env[key] = process.env[key];
  // Inside the desktop application, its own executable also runs the command line.
  if (process.versions.electron) env.ELECTRON_RUN_AS_NODE = "1";
  if (options.runId) env.EPUB_OPTIMIZER_RUN_ID = options.runId;
  Object.assign(env, {
    HOME: options.directory,
    TMPDIR: options.directory,
    TMP: options.directory,
    TEMP: options.directory,
  });
  const pipeline =
    options.pipelinePath ?? fileURLToPath(new URL("../pipeline.js", import.meta.url));
  const child = spawn(process.execPath, [pipeline, ...options.args], {
    cwd: options.directory,
    env,
    detached: process.platform !== "win32",
    stdio: ["ignore", "pipe", "pipe"],
  });
  let reason: UiKey | undefined;
  let stopping: Promise<void> | undefined;
  const closed = new Promise<number | null>((resolve) => {
    child.once("error", () => resolve(null));
    child.once("close", resolve);
  });
  const signal = (name: NodeJS.Signals) => {
    if (!child.pid) return;
    try {
      if (process.platform === "win32") child.kill(name);
      else process.kill(-child.pid, name);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
    }
  };
  const stop = (message: UiKey): Promise<void> => {
    if (!stopping) {
      reason = message;
      stopping = (async () => {
        if (process.platform === "win32" && child.pid) {
          spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
            timeout: 5000,
            stdio: "ignore",
          });
          child.kill();
          await closed;
          return;
        }
        signal("SIGTERM");
        // The leader can exit before Java/font descendants; finish the group too.
        await delay(options.killGraceMs ?? 1000);
        signal("SIGKILL");
        await closed;
      })();
    }
    return stopping;
  };
  const decoder = new StringDecoder("utf8");
  let pending = "";
  child.stdout.on("data", (chunk: Buffer) => {
    pending += decoder.write(chunk);
    const lines = pending.split(/\r?\n/);
    pending = lines.pop()!.slice(-4096);
    for (const line of lines) {
      const stage = /^=== ([\w /-]{1,80}) ===$/.exec(line);
      if (stage) options.onStage?.(stage[1]!);
    }
  });
  // Drain diagnostics without retaining unbounded or untrusted console output.
  child.stderr.resume();
  const timer = setTimeout(() => {
    void stop("timeout").catch(() => undefined);
  }, options.timeoutMs);
  const ended = closed.then(async (code) => {
    clearTimeout(timer);
    if (stopping) await stopping;
    return { code, reason };
  });
  options.onProcess?.(ended);
  return { ended, stop };
}
