import path from "node:path";
import { findPackageRoot } from "./package-root.js";

const config = {
  // Default file paths
  inputEPUB: "mybook.epub",
  outputEPUB: "mybook_opt.epub",
  tempDir: "temp_epub",

  // Language settings
  lang: "fr", // Current language (fr = French, en = English)
  defaultLang: "en",

  // CSS optimization options
  cssOptions: {
    level: 2,
  },

  // Image optimization options
  jpegOptions: {
    quality: 70,
  },

  pngOptions: {
    quality: 0.6,
  },

  // Archive options
  archiveOptions: {
    zlib: { level: 9 },
  },
  archiveLimits: {
    maxEntries: 20_000,
    maxEntryBytes: 512 * 1024 * 1024,
    maxTotalBytes: 2 * 1024 * 1024 * 1024,
    maxCompressionRatio: 1_000,
  },

  // EPUBCheck path
  epubcheckPath:
    process.env.EPUBCHECK_PATH ??
    path.join(findPackageRoot(import.meta.url), "epubcheck", "epubcheck.jar"),
  epubcheckTimeoutMs: 120_000,

  // UI Localization
  labels: {
    fr: {
      cover: "Couverture",
    },
    en: {
      cover: "Cover",
    },
  },
};

export default config;
