import { readCliConfig, protectCliConfig } from "./utils/cli-config.js";
import yargs from "yargs/yargs";
import { hideBin } from "yargs/helpers";
import config from "./utils/config.js";
import type { Args } from "./types.js";
import fs from "fs-extra";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { DEFAULT_FILE_CONCURRENCY } from "./utils/files.js";
import { applyPipelineOptions } from "./utils/pipeline-options.js";
import { findPackageRoot } from "./utils/package-root.js";
import { DEFAULT_MIN_IMAGE_SSIM, resolveMinImageSsim } from "./utils/image-quality.js";
import { resolveTargetSize } from "./utils/target-size.js";

const packageJson = JSON.parse(
  fs.readFileSync(path.join(findPackageRoot(import.meta.url), "package.json"), "utf8")
);

interface BookPaths {
  input: string;
  output: string;
  /** No file was given: `input` is only the default name. */
  defaultInput: boolean;
}

/** Options that keep their meaning when only validating the input EPUB. */
const VALIDATE_ONLY_OPTIONS = new Set([
  "validate-only",
  "input",
  "strict",
  "validation-timeout",
  "report-json",
  "overwrite",
  "profile",
  "lang",
  "config",
]);

/** Resolve the book from `epub-optimizer book.epub` or --input, and its default output. */
function resolveBookPaths(
  books: string[],
  argv: { input: string; output: string },
  explicit: string[],
  configFile: Record<string, unknown>
): BookPaths {
  const hasOption = (flag: RegExp) => explicit.some((value) => flag.test(value));
  const hasInputOption = hasOption(/^(--input(=|$)|-i)/);
  const hasOutput = hasOption(/^(--output(=|$)|-o)/) || "output" in configFile;
  if (books.length > 1)
    throw new Error(
      "Only one EPUB can be given. Put a file name that contains spaces in quotes, or use --batch and --output-dir to optimize a folder."
    );
  const [book] = books;
  if (book === undefined)
    return {
      input: argv.input,
      output: argv.output,
      defaultInput: !hasInputOption && !("input" in configFile),
    };
  if (hasInputOption)
    throw new Error(
      `Give one EPUB, either directly or with --input. Unexpected: ${book}. Put a file name that contains spaces in quotes.`
    );
  const { dir, name } = path.parse(book);
  return {
    input: book,
    output: hasOutput ? argv.output : path.join(dir, `${name}_opt.epub`),
    defaultInput: false,
  };
}

/**
 * Parse command line arguments
 * @returns Promise<Args> Parsed CLI options
 */
async function parseArguments(): Promise<Args> {
  let bookPaths: BookPaths | undefined;
  let tempChosen = false;
  const parsed = await yargs(hideBin(process.argv))
    .parserConfiguration({ "parse-positional-numbers": false })
    .config(
      "config",
      "Load explicit JSON configuration (CLI options take precedence)",
      readCliConfig
    )
    .usage(`${packageJson.description}\n\nUsage: epub-optimizer <book.epub> [options]`)
    .option("input", {
      alias: "i",
      describe: "Input EPUB file path (same as giving the file directly)",
      type: "string",
      default: config.inputEPUB,
    })
    .option("output", {
      alias: "o",
      describe: "Output EPUB file path",
      type: "string",
      default: config.outputEPUB,
      defaultDescription: `<book>_opt.epub beside a file given directly, otherwise ${config.outputEPUB}`,
    })
    .option("overwrite", {
      type: "boolean",
      default: true,
      describe: "Replace existing outputs and reports; --no-overwrite requires new files",
    })
    .option("batch", {
      describe: "Optimize regular EPUB files in this directory (non-recursive)",
      type: "string",
    })
    .option("jobs", {
      describe: "Concurrent batch books (1-4); each has its own image and Java memory use",
      type: "number",
      default: 1,
    })
    .option("storage", {
      describe: "Inspect watcher output storage without deleting files",
      type: "string",
    })
    .option("storage-plan", {
      describe: "Save a new read-only storage purge preview",
      type: "string",
    })
    .option("apply-storage-plan", {
      describe: "Apply a saved and reverified storage plan",
      type: "string",
    })
    .option("keep-revisions", {
      describe: "Successful revisions retained per original (minimum 1)",
      type: "number",
      default: 2,
    })
    .option("watch", {
      describe: "Continuously optimize stable EPUB files in this directory (non-recursive)",
      type: "string",
    })
    .option("watch-settle-ms", {
      describe: "Wait this long without file changes before processing a watched EPUB",
      type: "number",
      default: 3000,
    })
    .option("output-dir", {
      describe: "Destination directory for batch/watch outputs and per-book reports",
      type: "string",
    })
    .option("temp", {
      alias: "t",
      describe: "New temporary directory (must not already exist); unique by default",
      type: "string",
      default: () => `${config.tempDir}-${randomUUID()}`,
      defaultDescription: "unique temp_epub-<id> directory",
    })
    .option("jpg-quality", {
      describe: "JPEG compression quality (0-100)",
      type: "number",
      default: config.jpegOptions.quality,
    })
    .option("png-quality", {
      describe: "PNG compression quality (0-1 scale, use decimal)",
      type: "number",
      default: config.pngOptions.quality,
    })
    .option("min-image-ssim", {
      describe:
        "Minimum SSIM (0-1) for lossy image re-encodes; lower-scoring images are re-encoded at higher quality or kept. 0 disables",
      type: "number",
      default: DEFAULT_MIN_IMAGE_SSIM,
    })
    .option("preserve-cover", {
      describe:
        "Keep the declared cover image byte for byte (no resizing, re-encoding or conversion)",
      type: "boolean",
      default: false,
    })
    .option("convert-webp", {
      describe:
        "Convert PNG and JPEG images to WebP when smaller (EPUB 3 only; older readers may not display WebP)",
      type: "boolean",
      default: false,
    })
    .option("grayscale", {
      describe:
        "Make images black and white when smaller, for e-readers without color (colors are lost)",
      type: "boolean",
      default: false,
    })
    .option("recompress-png", {
      describe:
        "Compress PNG images again without changing any pixel; slower (lossless preset only)",
      type: "boolean",
      default: false,
    })
    .option("png-background", {
      describe:
        "Flatten eligible transparent PNGs onto an opaque #RRGGBB color before JPEG conversion",
      type: "string",
      requiresArg: true,
    })
    .option("lang", {
      describe: "UI language for labels (e.g. fr, en)",
      type: "string",
      default: config.lang,
    })
    .option("fonts", {
      describe: "Enable conservative HarfBuzz font subsetting (optional)",
      type: "boolean",
      default: false,
    })
    .option("preset", {
      describe: "Optimization preset",
      choices: ["balanced", "lossless", "author"] as const,
      default: "balanced" as const,
    })
    .option("repair", {
      describe: "Apply potentially modifying XHTML repair passes",
      type: "boolean",
      default: false,
    })
    .option("author-workflow", {
      describe: "Enable this project's complete author workflow (includes --repair)",
      type: "boolean",
      default: false,
    })
    .option("author-config", {
      describe: "JSON overrides for the author workflow's summary, cover, and CSS class mapping",
      type: "string",
    })
    .option("convert-png", {
      describe: "Convert large opaque PNG files to JPEG when safe",
      type: "boolean",
    })
    .option("lazy-loading", {
      describe: 'Add loading="lazy" to XHTML images',
      type: "boolean",
    })
    .option("max-image-dim", {
      describe: "Maximum image width/height in pixels; 0 disables resizing",
      type: "number",
    })
    .option("target-size", {
      describe:
        "Best-effort maximum size of the optimized book in MB: images get smaller, down to 800 pixels, until it fits",
      type: "number",
    })
    .option("strict", {
      describe: "Fail when a processing step emits warnings or errors",
      type: "boolean",
      default: false,
    })
    // Used by the local interface, which shows a note instead of refusing the book.
    .option("accept-adaptations", {
      describe: "In strict mode, accept what the optimizer leaves alone to protect the book",
      type: "boolean",
      hidden: true,
    })
    .option("validation-timeout", {
      describe: "Maximum EPUBCheck runtime in milliseconds",
      type: "number",
      default: config.epubcheckTimeoutMs,
    })
    .option("image-concurrency", {
      describe: "Concurrent image operations (1-64); lower values reduce memory use",
      type: "number",
      default: DEFAULT_FILE_CONCURRENCY,
    })
    .option("profile", {
      describe: "Print execution time for each pipeline step",
      type: "boolean",
      default: false,
    })
    .option("report-json", {
      describe: "Write a structured pipeline report to this JSON file",
      type: "string",
    })
    .option("report-html", {
      describe: "Write a standalone HTML optimization report",
      type: "string",
    })
    .option("doctor", {
      alias: "inspect",
      describe: "Inspect an EPUB without optimizing or writing an output EPUB",
      type: "boolean",
      default: false,
    })
    .option("validate-only", {
      describe: "Check the input EPUB with EPUBCheck without optimizing or writing an EPUB",
      type: "boolean",
      default: false,
    })
    .option("install-epubcheck", {
      describe: "Download and install the EPUBCheck validator, then exit",
      type: "boolean",
    })
    .option("clean", {
      describe: "Remove temporary files after a successful run; --no-clean keeps them",
      type: "boolean",
      defaultDescription: "true, or false with --temp",
    })
    .example("epub-optimizer book.epub", "Optimize into book_opt.epub, beside the original")
    .example("pnpm optimize -i book.epub -o book-optimized.epub", "Choose the output file")
    .example("epub-optimizer book.epub --no-clean", "Keep the temporary files for inspection")
    .example("pnpm optimize -i book.epub -o book-opt.epub --jpg-quality 85", "Higher JPEG quality")
    .example("pnpm optimize -i book.epub -o book-opt.epub --png-quality 0.9", "Higher PNG quality")
    .example("pnpm optimize -i book.epub -o book-opt.epub --fonts", "Enable font subsetting")
    .example("pnpm optimize:lossless -i book.epub -o book-opt.epub", "Avoid lossy image changes")
    .example("pnpm optimize:repair -i book.epub -o book-opt.epub", "Apply XHTML repair passes")
    .example(
      "pnpm optimize:author -i book.epub -o book-opt.epub",
      "Use the project author's complete Pages/manual-summary workflow"
    )
    .example(
      "pnpm optimize:author -i book.epub -o book-opt.epub --author-config author-workflow.json",
      "Override the author workflow's summary, cover, and CSS class mapping"
    )
    .example(
      "epub-optimizer -i input.epub -o output.epub --jpg-quality 85 --png-quality 0.8",
      "Custom image settings"
    )
    .example("epub-optimizer --doctor book.epub", "Inspect without modifying the EPUB")
    .example("epub-optimizer --validate-only book.epub", "Check the EPUB with EPUBCheck only")
    .example("epub-optimizer --install-epubcheck", "Install the required EPUB validator")
    .help()
    .alias("help", "h")
    .version(packageJson.version)
    .alias("version", "v")
    // Unknown options are refused; the one accepted positional is checked below.
    .strictOptions()
    .showHelpOnFail(false, "Run epub-optimizer --help to see all options.")
    .check((argv) => {
      if (argv.config !== undefined && typeof argv.config !== "string")
        throw new Error("Choose a single --config file.");
      for (const key of ["storage", "storage-plan", "apply-storage-plan"] as const) {
        if (argv[key] !== undefined && !argv[key]?.trim())
          throw new Error(`--${key} requires a non-empty path.`);
      }
      const argvValues = hideBin(process.argv);
      const separator = argvValues.indexOf("--");
      // Anything after a bare "--" is a file name, even when it starts with a dash.
      const explicit = separator < 0 ? argvValues : argvValues.slice(0, separator);
      const configFile = typeof argv.config === "string" ? readCliConfig(argv.config) : {};
      const books = argv._.map(String);
      bookPaths = resolveBookPaths(books, argv, explicit, configFile);
      tempChosen =
        explicit.some((value) => /^(--temp(=|$)|-t)/.test(value)) || "temp" in configFile;
      if (typeof argv.config === "string")
        protectCliConfig(
          argv.config,
          [bookPaths.output, argv["report-json"], argv["report-html"]],
          argv["output-dir"]
        );
      if (argv["validate-only"]) {
        // Optimization settings would be silently ignored, so refuse them,
        // including from a configuration file.
        const shortNames: Record<string, string> = { i: "input", o: "output", t: "temp" };
        const given = [
          ...explicit.flatMap((value) => {
            const long = /^--(?:no-)?([A-Za-z][A-Za-z0-9-]*)/.exec(value)?.[1];
            if (long) return [long.replace(/[A-Z]/g, (char) => `-${char.toLowerCase()}`)];
            const short = /^-([a-z])/.exec(value)?.[1];
            return short && shortNames[short] ? [shortNames[short]] : [];
          }),
          ...Object.keys(configFile),
        ];
        const refused = [...new Set(given)].filter((name) => !VALIDATE_ONLY_OPTIONS.has(name));
        if (refused.length > 0)
          throw new Error(
            `--validate-only checks the input EPUB only and cannot be combined with ${refused.map((name) => `--${name}`).join(", ")}.`
          );
      }
      if (argv["install-epubcheck"] && argvValues.length > 1)
        throw new Error("--install-epubcheck cannot be combined with other options.");
      const hasExplicitPaths =
        books.length > 0 ||
        explicit.some(
          (value) => /^(--input|--output|--temp)(=|$)/.test(value) || /^-[iot]/.test(value)
        ) ||
        ["input", "output", "temp"].some((key) => key in configFile);
      if (!argv.overwrite && (argv.watch || argv.storage || argv["apply-storage-plan"]))
        throw new Error("--no-overwrite is unavailable for watch and storage maintenance.");
      if (argv.storage || argv["apply-storage-plan"]) {
        if (
          hasExplicitPaths ||
          argv.config ||
          argv.watch ||
          argv.batch ||
          argv.doctor ||
          argv.inspect ||
          argv["output-dir"] ||
          argv["report-json"] ||
          argv["report-html"] ||
          (argv.storage && argv["apply-storage-plan"])
        )
          throw new Error(
            "Storage maintenance cannot be combined with optimization modes or reports."
          );
        if (argv["apply-storage-plan"] && argv["storage-plan"])
          throw new Error("Choose storage preview or apply, not both.");
      } else if (argv["storage-plan"]) throw new Error("--storage-plan requires --storage.");
      if (!Number.isSafeInteger(argv["keep-revisions"]) || argv["keep-revisions"] < 1)
        throw new Error("--keep-revisions must be an integer of at least 1.");
      if (!Number.isSafeInteger(argv.jobs) || argv.jobs < 1 || argv.jobs > 4)
        throw new Error("--jobs must be an integer between 1 and 4.");
      if (argv.jobs !== 1 && !argv.batch) throw new Error("--jobs requires --batch.");
      if (argv.watch && argv.batch) throw new Error("--watch cannot be combined with --batch.");
      if (!Number.isSafeInteger(argv["watch-settle-ms"]) || argv["watch-settle-ms"] < 1000)
        throw new Error("--watch-settle-ms must be an integer of at least 1000.");
      if (argv.watch && (argv["report-json"] || argv["report-html"]))
        throw new Error("Watch writes per-book JSON and HTML reports automatically.");
      if (argv.batch || argv.watch) {
        if (!argv["output-dir"]) throw new Error("--batch/--watch requires --output-dir.");
        if (argv.doctor || argv.inspect)
          throw new Error("--batch/--watch supports optimization only.");
        if (hasExplicitPaths) {
          throw new Error(
            "--batch/--watch cannot be combined with a single EPUB, --input, --output or --temp."
          );
        }
      } else if (argv["output-dir"]) throw new Error("--output-dir requires --batch or --watch.");
      if (argv["report-html"] && (argv.doctor || argv.inspect))
        throw new Error("--report-html is for optimization runs; use --report-json with --doctor.");
      if (
        !Number.isInteger(argv["image-concurrency"]) ||
        argv["image-concurrency"] < 1 ||
        argv["image-concurrency"] > 64
      ) {
        throw new Error("--image-concurrency must be an integer between 1 and 64.");
      }
      if (
        !Number.isSafeInteger(argv["validation-timeout"]) ||
        argv["validation-timeout"] <= 0 ||
        argv["validation-timeout"] > 2_147_483_647
      ) {
        throw new Error(
          "--validation-timeout must be a positive integer no larger than 2147483647."
        );
      }
      const jpgQuality = Number(argv["jpg-quality"]);
      const pngQuality = Number(argv["png-quality"]);
      const maxImageDim = argv["max-image-dim"];
      if (jpgQuality < 0 || jpgQuality > 100) {
        throw new Error("--jpg-quality must be between 0 and 100.");
      }
      if (pngQuality < 0 || pngQuality > 1) {
        throw new Error("--png-quality must be between 0 and 1.");
      }
      resolveMinImageSsim(argv["min-image-ssim"]);
      resolveTargetSize({ targetSize: argv["target-size"], preset: argv.preset });
      if (argv["target-size"] !== undefined && (argv.doctor || argv.inspect))
        throw new Error("--target-size is for optimization only, not doctor mode.");
      if (maxImageDim !== undefined && Number(maxImageDim) < 0) {
        throw new Error("--max-image-dim must be 0 or greater.");
      }
      if (argv["author-config"] && argv.preset !== "author" && argv["author-workflow"] !== true) {
        throw new Error("--author-config requires --preset author or --author-workflow.");
      }
      return true;
    })
    .parseAsync();

  // yargs exposes both kebab-case and camelCase keys at runtime; `Args`
  // reflects that. A single assertion is enough — no `unknown` bridge.
  return applyPipelineOptions({
    ...(parsed as unknown as Args),
    ...bookPaths,
    // A directory chosen with --temp is meant to be inspected, so it is kept by default.
    clean: parsed.clean ?? !tempChosen,
  });
}

export { parseArguments };
