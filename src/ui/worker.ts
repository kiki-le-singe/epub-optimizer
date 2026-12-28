import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import { constants, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { StringDecoder } from "node:string_decoder";
import type { Preset } from "../types.js";
import { AUTHOR_CONFIG_FILE, DEFAULT_MINUTES, optionArguments, type UiOptions } from "./options.js";
import type { TargetSizeReport } from "../utils/target-size.js";
import type { UiKey } from "./translations.js";
import { listImagePairs, type UiImagePair } from "./images.js";
import { ADAPTATIONS, type Adaptation } from "../utils/diagnostics.js";
import { printableName, WEIGHT_CATEGORIES, type WeightCategory } from "../utils/epub-weight.js";

/** What the image quality guard measured, without any book-derived text. */
export interface UiImageQuality {
  /** Lossy encodes that were measured. */
  checked: number;
  /** Lowest SSIM among the encodes that were kept; null when none was kept. */
  lowestSsim: number | null;
  /** Images converted to WebP. */
  toWebp: number;
  /** Images written in black and white. */
  grayscale: number;
  /** Images re-encoded at higher quality after falling below the threshold. */
  fallback: number;
  /** Images left byte-for-byte unchanged because no encode was faithful enough. */
  keptOriginal: number;
}
export interface UiSummary {
  inputBytes: number;
  outputBytes: number;
  reductionPercent: number;
  errors: number;
  warnings: number;
  images?: UiImageQuality;
  /** What was left alone to protect a special book. */
  adaptations?: Adaptation[];
  target?: UiTarget;
}

/** Outcome of a requested maximum size. */
export interface UiTarget {
  /** Requested size in bytes. */
  bytes: number;
  reached: boolean;
  /** Longest image side in pixels, when images had to be reduced below the usual limit. */
  imageLimit?: number;
  /** WebP images, not used here, could make the book lighter. */
  webpSuggested?: true;
}

/** Reads the outcome of a requested maximum size; undefined without a usable one. */
export function summarizeTarget(targetSize: unknown): UiTarget | undefined {
  const target = targetSize as Partial<TargetSizeReport> | undefined;
  if (!Number.isSafeInteger(target?.bytes) || typeof target?.reached !== "boolean")
    return undefined;
  const limit = target.maxImageDim;
  const reduced = Number.isSafeInteger(limit) && limit !== target.attempts?.[0]?.maxImageDim;
  return {
    bytes: target.bytes!,
    reached: target.reached,
    ...(reduced ? { imageLimit: limit } : {}),
    ...(!target.reached && target.webpSuggested === true ? { webpSuggested: true } : {}),
  };
}

/** Counts guard outcomes from a pipeline report; undefined when the guard recorded nothing usable. */
export function summarizeImageQuality(imageQuality: unknown): UiImageQuality | undefined {
  const records = (imageQuality as { images?: unknown } | undefined)?.images;
  if (!Array.isArray(records)) return undefined;
  const summary: UiImageQuality = {
    checked: 0,
    lowestSsim: null,
    toWebp: 0,
    grayscale: 0,
    fallback: 0,
    keptOriginal: 0,
  };
  for (const record of records as Array<Record<string, unknown>>) {
    const { ssim, outcome, operation } = record ?? {};
    if (typeof ssim !== "number" || !(ssim >= 0 && ssim <= 1)) continue;
    if (outcome !== "accepted" && outcome !== "fallback" && outcome !== "kept-original") continue;
    summary.checked++;
    if (outcome === "kept-original") {
      summary.keptOriginal++;
      continue;
    }
    if (outcome === "fallback") summary.fallback++;
    if (operation === "to-webp") summary.toWebp++;
    if (record.grayscale === true) summary.grayscale++;
    summary.lowestSsim = Math.min(summary.lowestSsim ?? 1, ssim);
  }
  return summary.checked > 0 ? summary : undefined;
}
/** "inspect" runs the doctor and "validate" runs EPUBCheck only; neither writes an EPUB. */
export type UiMode = "optimize" | "inspect" | "validate";
/** Finding codes the interface can explain; other doctor codes stay in the JSON report. */
export const UI_FINDING_CODES = [
  "internal-dtd",
  "drm",
  "missing-references",
  "damaged-images",
  "missing-epub3-nav",
  "image-heavy",
  "media-heavy",
  "font-heavy",
  "large-raster-images",
  "png-conversion-candidates",
  "webp-images",
  "unused-images",
  "a11y-missing-package-language",
  "a11y-documents-without-language",
  "a11y-images-without-text-alternative",
  "a11y-empty-alt",
  "a11y-missing-metadata",
  "a11y-page-breaks-without-page-list",
] as const;
export type UiFindingCode = (typeof UI_FINDING_CODES)[number];
/** Where the bytes of the book go, once compressed. */
export interface UiWeight {
  /** Heaviest first. "other" includes the ZIP structure, so that the sizes add up to the file. */
  categories: Array<{ category: WeightCategory; bytes: number }>;
  /** Heaviest files. Names come from the book: shortened, without control characters. */
  largest: Array<{ name: string; category: WeightCategory; bytes: number }>;
}
/** Numbers and known codes only: the names in `weight` are the one book-derived text shown. */
export interface UiDiagnosis {
  blocked: boolean;
  codes: UiFindingCode[];
  archiveBytes: number;
  documents: number;
  missingReferences: number;
  /** Absent when the archive sizes could not be read. */
  weight?: UiWeight;
  images: {
    count: number;
    archivePercent: number | null;
    large: number;
    pngCandidates: number;
    webp: number;
    damaged: number;
    unused: number;
  };
  accessibility: {
    documents: number;
    documentsWithoutLanguage: number;
    images: number;
    imagesWithoutTextAlternative: number;
    emptyAlt: number;
    missingMetadata: string[];
    pageBreaks: number;
  };
}
/** EPUBCheck totals of a validation-only run, plus the checked file size. */
export interface UiValidation {
  fatals: number;
  errors: number;
  warnings: number;
  bytes: number;
}
export interface UiResult {
  success: boolean;
  summary?: UiSummary;
  validation?: UiValidation;
  diagnosis?: UiDiagnosis;
  /** Changed images to compare; entry names stay on the server. */
  comparisons?: UiImagePair[];
  error?: string;
  errorCode?: UiKey;
  reports: { json: boolean; html: boolean };
}
export interface UiWorker {
  done: Promise<UiResult>;
  stop: () => Promise<void>;
}

async function availableReports(directory: string): Promise<{ json: boolean; html: boolean }> {
  const reports = { json: false, html: false };
  for (const [kind, file] of [
    ["json", "report.json"],
    ["html", "report.html"],
  ] as const) {
    const stat = await fs.lstat(path.join(directory, file)).catch(() => undefined);
    reports[kind] = !!stat?.isFile() && stat.nlink === 1 && stat.size <= 16 * 1024 * 1024;
  }
  return reports;
}

// The report is written by the worker inside the job directory: refuse links and oversized files.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function readJsonReport(directory: string): Promise<any> {
  const handle = await fs.open(
    path.join(directory, "report.json"),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
  );
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 16 * 1024 * 1024)
      throw new Error("Unsafe report");
    return JSON.parse(await handle.readFile("utf8"));
  } finally {
    await handle.close();
  }
}

const MAX_SHOWN_FILES = 5;
const MAX_NAME_LENGTH = 80;

/** Reads the weight of a doctor report; undefined unless every size fits in the archive. */
export function summarizeWeight(weight: unknown, archiveBytes: number): UiWeight | undefined {
  const { categories, largest } = (weight ?? {}) as { categories?: unknown; largest?: unknown };
  if (!Array.isArray(categories) || !Array.isArray(largest)) return undefined;
  const read = (entry: { category?: unknown; compressedBytes?: unknown } | null) => {
    const category = WEIGHT_CATEGORIES.find((known) => known === entry?.category);
    const bytes = entry?.compressedBytes;
    return category && typeof bytes === "number" && Number.isSafeInteger(bytes) && bytes >= 0
      ? { category, bytes }
      : undefined;
  };
  const sizes = new Map<WeightCategory, number>();
  for (const entry of categories) {
    const size = read(entry);
    if (!size || sizes.has(size.category)) return undefined;
    sizes.set(size.category, size.bytes);
  }
  const structure = [...sizes.values()].reduce((left, bytes) => left - bytes, archiveBytes);
  if (sizes.size === 0 || structure < 0) return undefined;
  sizes.set("other", (sizes.get("other") ?? 0) + structure);
  return {
    categories: [...sizes]
      .map(([category, bytes]) => ({ category, bytes }))
      .sort((a, b) => b.bytes - a.bytes),
    largest: largest.slice(0, MAX_SHOWN_FILES).flatMap((entry) => {
      const size = read(entry);
      if (!size || typeof entry.path !== "string") return [];
      const name = printableName(path.posix.basename(entry.path));
      const characters = [...name];
      return [
        {
          // The end of a name often tells two files apart, and carries the extension.
          name:
            characters.length > MAX_NAME_LENGTH
              ? characters.slice(0, MAX_NAME_LENGTH / 2).join("") +
                "…" +
                characters.slice(1 - MAX_NAME_LENGTH / 2).join("")
              : name,
          ...size,
        },
      ];
    }),
  };
}

/** Reduces a doctor report to what the interface shows. */
export async function readUiDiagnosis(
  directory: string,
  exitCode: number | null
): Promise<UiResult> {
  const reports = { json: (await availableReports(directory)).json, html: false };
  try {
    if (exitCode !== 0 || !reports.json) throw new Error("Missing diagnosis");
    const report = await readJsonReport(directory);
    const count = (value: unknown): number =>
      typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0;
    const length = (value: unknown): number => (Array.isArray(value) ? value.length : 0);
    if (typeof report?.analysisComplete !== "boolean" || count(report.archiveBytes) <= 0)
      throw new Error("Invalid diagnosis");
    const known = new Set<string>(UI_FINDING_CODES);
    const a11y = report.accessibility ?? {};
    const percent = report.images?.archivePercent;
    return {
      success: true,
      reports,
      diagnosis: {
        blocked: report.optimization?.blocked === true || !report.analysisComplete,
        codes: [
          ...(Array.isArray(report.risks) ? report.risks : []),
          ...(Array.isArray(a11y.issues) ? a11y.issues : []),
        ]
          .map((finding: { code?: unknown }) => finding?.code)
          .filter((code): code is UiFindingCode => typeof code === "string" && known.has(code)),
        archiveBytes: count(report.archiveBytes),
        documents: count(report.content?.contentDocuments),
        missingReferences: count(report.references?.missing),
        weight: summarizeWeight(report.weight, report.archiveBytes),
        images: {
          count: count(report.images?.count),
          archivePercent:
            typeof percent === "number" && percent >= 0 && percent <= 100 ? percent : null,
          large: length(report.images?.largeRasterImages),
          pngCandidates: length(report.images?.opaquePngCandidates),
          webp: count(report.images?.byMediaType?.["image/webp"]?.count),
          damaged: length(report.images?.damaged),
          unused: length(report.images?.unused),
        },
        accessibility: {
          documents: count(a11y.language?.documents),
          documentsWithoutLanguage: length(a11y.language?.documentsWithoutLanguage),
          images: count(a11y.images?.total),
          imagesWithoutTextAlternative: count(a11y.images?.withoutTextAlternative),
          emptyAlt: count(a11y.images?.emptyAlt),
          missingMetadata: (
            ["accessMode", "accessibilityFeature", "accessibilityHazard"] as const
          ).filter((name) => length(a11y.metadata?.[name]) === 0),
          pageBreaks: count(a11y.pageNavigation?.pageBreaks),
        },
      },
    };
  } catch {
    return { success: false, errorCode: "analysisFailed", reports };
  }
}

/** Reduces a validation-only report to EPUBCheck totals; book-derived messages stay in the JSON. */
export async function readUiValidation(
  directory: string,
  exitCode: number | null
): Promise<UiResult> {
  const reports = { json: (await availableReports(directory)).json, html: false };
  try {
    if (!reports.json) throw new Error("Missing report");
    const report = await readJsonReport(directory);
    const totals = report.validation?.totals;
    const count = (value: unknown): number =>
      typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : -1;
    const validation = {
      fatals: count(totals?.fatals),
      errors: count(totals?.errors),
      warnings: count(totals?.warnings),
      bytes: (await fs.lstat(path.join(directory, "input.epub"))).size,
    };
    if (report.mode !== "validate-only" || Object.values(validation).some((value) => value < 0))
      throw new Error("Invalid validation report");
    const valid =
      exitCode === 0 && report.success === true && validation.fatals + validation.errors === 0;
    return { success: valid, validation, reports };
  } catch {
    return { success: false, errorCode: "validationFailed", reports };
  }
}

export async function readUiReport(
  directory: string,
  exitCode: number | null,
  /** The user accepted a book with EPUBCheck warnings; errors are always refused. */
  acceptWarnings = false
): Promise<UiResult> {
  const reports = await availableReports(directory);
  try {
    if (!reports.json) throw new Error("Missing report");
    const report = await readJsonReport(directory);
    const output = await fs.lstat(path.join(directory, "optimized.epub")).catch(() => undefined);
    const totals = report.validation?.totals;
    const sizes = report.sizes;
    if (
      exitCode !== 0 ||
      report.success !== true ||
      report.content?.integrity?.valid !== true ||
      report.validation?.exitCode !== 0 ||
      !totals ||
      totals.fatals !== 0 ||
      totals.errors !== 0 ||
      !Number.isSafeInteger(totals.warnings) ||
      totals.warnings < 0 ||
      (totals.warnings > 0 && !acceptWarnings) ||
      !output?.isFile() ||
      output.nlink !== 1 ||
      !sizes ||
      !Number.isSafeInteger(sizes.inputBytes) ||
      sizes.inputBytes <= 0 ||
      sizes.outputBytes !== output.size ||
      output.size <= 0 ||
      !Number.isFinite(sizes.reductionPercent)
    ) {
      const message =
        typeof report.error === "string"
          ? report.error.split(directory).join("[livre]").slice(0, 1500)
          : undefined;
      return { success: false, errorCode: "processingFailed", error: message, reports };
    }
    return {
      success: true,
      reports,
      summary: {
        inputBytes: sizes.inputBytes,
        outputBytes: sizes.outputBytes,
        reductionPercent: sizes.reductionPercent,
        errors: totals.errors,
        warnings: totals.warnings,
        images: summarizeImageQuality(report.imageQuality),
        adaptations: ADAPTATIONS.filter(
          (code) => Array.isArray(report.adaptations) && report.adaptations.includes(code)
        ),
        target: summarizeTarget(report.targetSize),
      },
      // A comparison is a convenience: an unreadable archive must not fail a validated result.
      comparisons: await listImagePairs(
        report.imageQuality?.images,
        path.join(directory, "input.epub"),
        path.join(directory, "optimized.epub")
      ).catch(() => []),
    };
  } catch {
    return { success: false, errorCode: "processingFailed", reports };
  }
}

/**
 * Isolate the existing CLI and its Java/font children from the HTTP event loop.
 * The options apply to the optimize mode only, except the time limit.
 */
export function runUiWorker(
  options: {
    directory: string;
    preset: Preset;
    /** "inspect" runs the read-only doctor instead of optimizing. */
    mode?: UiMode;
    onStage: (name: string) => void;
    pipelinePath?: string;
    timeoutMs?: number;
    killGraceMs?: number;
  } & Partial<UiOptions>
): UiWorker {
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
  Object.assign(env, {
    HOME: options.directory,
    TMPDIR: options.directory,
    TMP: options.directory,
    TEMP: options.directory,
  });
  const pipeline =
    options.pipelinePath ?? fileURLToPath(new URL("../pipeline.js", import.meta.url));
  const inspect = options.mode === "inspect";
  const validate = options.mode === "validate";
  const { minutes, authorConfig, concurrency = 1 } = options;
  if (!inspect && !validate && authorConfig !== undefined)
    writeFileSync(path.join(options.directory, AUTHOR_CONFIG_FILE), authorConfig, {
      flag: "wx",
      mode: 0o600,
    });
  const child = spawn(
    process.execPath,
    inspect
      ? [pipeline, "--doctor", "-i", "input.epub", "--report-json", "report.json"]
      : validate
        ? [
            ...[pipeline, "--validate-only", "-i", "input.epub", "--report-json", "report.json"],
            ...optionArguments({ minutes }),
          ]
        : [
            pipeline,
            "-i",
            "input.epub",
            "-o",
            "optimized.epub",
            "--preset",
            options.preset,
            ...(options.warnings ? [] : ["--strict"]),
            "--accept-adaptations",
            "--clean",
            "--report-json",
            "report.json",
            "--report-html",
            "report.html",
            ...optionArguments({ ...options, concurrency }),
          ],
    {
      cwd: options.directory,
      env,
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
    }
  );
  let reason: UiKey | undefined;
  let stopping: Promise<void> | undefined;
  const closed = new Promise<number | null>((resolve) => {
    child.once("error", () => resolve(null));
    child.once("close", (code) => resolve(code));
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
      if (stage) options.onStage(stage[1]!);
    }
  });
  // Drain diagnostics without retaining unbounded or untrusted console output.
  child.stderr.resume();
  const timer = setTimeout(
    () => {
      void stop("timeout").catch(() => undefined);
    },
    options.timeoutMs ?? (minutes ?? DEFAULT_MINUTES) * 60_000
  );
  const done = closed.then(async (code) => {
    clearTimeout(timer);
    if (stopping) await stopping;
    if (reason) return { success: false, errorCode: reason, reports: { json: false, html: false } };
    return inspect
      ? readUiDiagnosis(options.directory, code)
      : validate
        ? readUiValidation(options.directory, code)
        : readUiReport(options.directory, code, options.warnings);
  });
  return { done, stop: () => stop("cancelled") };
}
