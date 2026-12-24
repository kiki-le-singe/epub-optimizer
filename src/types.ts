export type Preset = "balanced" | "lossless" | "author";

export interface Args {
  input: string;
  /** Set by the CLI when no input was given and `input` is only the default name. */
  defaultInput?: boolean;
  batch?: string;
  /** Maximum concurrent books in batch mode; defaults to 1. */
  jobs?: number;
  storage?: string;
  storagePlan?: string;
  applyStoragePlan?: string;
  keepRevisions?: number;
  watch?: string;
  watchSettleMs?: number;
  outputDir?: string;
  output: string;
  /** Set false to create only new output and report files. */
  overwrite?: boolean;
  temp: string;
  clean: boolean;
  "jpg-quality": number;
  jpgQuality: number;
  "png-quality": number;
  pngQuality: number;
  /** Minimum SSIM for lossy image re-encodes; 0 disables. Defaults to 0.85 when omitted. */
  "min-image-ssim"?: number;
  minImageSsim?: number;
  /** Optional opaque #RRGGBB background for eligible PNG-to-JPEG conversion. */
  pngBackground?: string;
  "png-background"?: string;
  fonts: boolean;
  "author-workflow": boolean;
  authorWorkflow: boolean;
  "author-config"?: string;
  authorConfig?: string;
  repair: boolean;
  strict: boolean;
  /** Internal, for the local interface: strict mode accepts the optimizer's own adaptations. */
  "accept-adaptations"?: boolean;
  acceptAdaptations?: boolean;
  validationTimeout?: number;
  imageConcurrency?: number;
  profile: boolean;
  preset: Preset;
  "report-json"?: string;
  reportJson?: string;
  "report-html"?: string;
  reportHtml?: string;
  /** CLI action: install the pinned EPUBCheck, then exit. */
  "install-epubcheck"?: boolean;
  installEpubcheck?: boolean;
  doctor: boolean;
  inspect: boolean;
  "max-image-dim": number;
  maxImageDim: number;
  /** Best-effort maximum size of the optimized book, in megabytes (1 MB = 1,000,000 bytes). */
  "target-size"?: number;
  targetSize?: number;
  "convert-png": boolean;
  convertPng: boolean;
  /** Run EPUBCheck on the input EPUB only; nothing is optimized or written. */
  "validate-only"?: boolean;
  validateOnly?: boolean;
  /** Keep the declared cover image byte for byte through every image step. */
  "preserve-cover"?: boolean;
  preserveCover?: boolean;
  /** Opt-in conversion of PNG/JPEG images to WebP (EPUB 3 only). */
  "convert-webp"?: boolean;
  convertWebp?: boolean;
  /** Opt-in: make images black and white when that is smaller. */
  grayscale?: boolean;
  /** Opt-in: compress PNG pixel data again without changing it (lossless preset only). */
  "recompress-png"?: boolean;
  recompressPng?: boolean;
  "lazy-loading": boolean;
  lazyLoading: boolean;
  lossless: boolean;
  lang: string;
  _: (string | number)[];
  $0: string;
}
