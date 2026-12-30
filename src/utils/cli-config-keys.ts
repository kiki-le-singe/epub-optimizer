// Keys accepted in a --config file. Without any import: the page of the interface reads them too.
export const CONFIG_PATHS: ReadonlySet<string> = new Set([
  "input",
  "output",
  "temp",
  "batch",
  "watch",
  "output-dir",
  "report-json",
  "report-html",
  "author-config",
]);
export const CONFIG_STRINGS: ReadonlySet<string> = new Set([
  ...CONFIG_PATHS,
  "preset",
  "lang",
  "png-background",
]);
export const CONFIG_NUMBERS: ReadonlySet<string> = new Set([
  "jpg-quality",
  "png-quality",
  "min-image-ssim",
  "max-image-dim",
  "target-size",
  "image-concurrency",
  "validation-timeout",
  "watch-settle-ms",
  "jobs",
]);
export const CONFIG_BOOLEANS: ReadonlySet<string> = new Set([
  "fonts",
  "repair",
  "author-workflow",
  "convert-png",
  "preserve-cover",
  "convert-webp",
  "grayscale",
  "recompress-png",
  "lazy-loading",
  "strict",
  "profile",
  "clean",
  "overwrite",
  "doctor",
  "validate-only",
]);
