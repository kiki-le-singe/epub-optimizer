import type { Preset } from "../types.js";
import type { UiKey } from "./translations.js";

export const PRESETS: readonly Preset[] = ["balanced", "lossless", "author"];
export const DEFAULT_PRESET: Preset = "balanced";
/**
 * Image limits suggested by the interface besides the preset's own one (1600 pixels), in
 * pixels; 0 keeps the original dimensions. Any other value can be typed.
 */
export const IMAGE_SIZES = [1200, 0] as const;
/** Maximum book sizes suggested by the interface, in megabytes (1 MB = 1,000,000 bytes). */
export const TARGET_SIZES = [50, 25, 15, 10, 5] as const;
/** Longest processing time of a book when the user does not choose one, in minutes. */
export const DEFAULT_MINUTES = 15;
/** Languages of the labels written by the author workflow; the first one is the default. */
export const LABEL_LANGUAGES = ["fr", "en"] as const;
/** Longest author configuration, in bytes: it travels in the address of the request. */
export const MAX_AUTHOR_CONFIG = 4000;

/** Choices made for an optimization, besides its preset. */
export interface UiOptions {
  /** Convert images to WebP. */
  webp: boolean;
  /** Make images black and white. */
  grayscale: boolean;
  /** Keep the declared cover byte for byte. */
  cover: boolean;
  /** Recompress PNG images without changing pixels. */
  png: boolean;
  /** Remove unused characters from embedded fonts. */
  fonts: boolean;
  /** Apply the XHTML repairs, which the author preset always applies. */
  repair: boolean;
  /** Accept a book with warnings, as the command line does without --strict. */
  warnings: boolean;
  /** Keep the extracted files of each book in the working folder that the user chose. */
  keepFiles: boolean;
  /** Longest image side; undefined keeps the preset's limit. */
  imageSize?: number;
  /** Best-effort maximum size in megabytes. */
  targetSize?: number;
  /** JPEG quality, from 1 to 100. */
  jpgQuality?: number;
  /** PNG quality, from 0 to 100. */
  pngQuality?: number;
  /** Lowest accepted fidelity of a compressed image, from 0 (no check) to 1. */
  minSsim?: number;
  /** Images processed at the same time. */
  concurrency?: number;
  /** Longest processing time of a book, in minutes. It also limits analyses and checks. */
  minutes?: number;
  /** Convert large opaque PNG images to JPEG; undefined follows the preset. */
  convertPng?: boolean;
  /** Load images only when they are displayed; undefined follows the preset. */
  lazyLoading?: boolean;
  /** Opaque color put behind transparent PNG images so that they can become JPEG images. */
  background?: string;
  /** Language of the labels written by the author workflow. */
  labels?: (typeof LABEL_LANGUAGES)[number];
  /** JSON text of the author workflow configuration. */
  authorConfig?: string;
}

/**
 * Image settings that suit each reading device; the preset's own limit suits e-readers. WebP is
 * left out: not every reading application displays it, whatever the device.
 */
export const DEVICES = {
  any: { imageSize: undefined, grayscale: false },
  reader: { imageSize: undefined, grayscale: true },
  phone: { imageSize: 1200, grayscale: false },
  tablet: { imageSize: 2400, grayscale: false },
} as const satisfies Record<string, Pick<UiOptions, "imageSize" | "grayscale">>;
export type Device = keyof typeof DEVICES;

/** The device that these settings suit; undefined when the user chose other ones. */
export function deviceOf({ imageSize, grayscale }: UiOptions): Device | undefined {
  return (Object.keys(DEVICES) as Device[]).find(
    (name) => DEVICES[name].imageSize === imageSize && DEVICES[name].grayscale === grayscale
  );
}

type PresetRule = (preset: Preset) => boolean;
const always: PresetRule = () => true;
const lossless: PresetRule = (preset) => preset === "lossless";
const lossy: PresetRule = (preset) => preset !== "lossless";
const author: PresetRule = (preset) => preset === "author";

/**
 * What the page, the local server and the optimizer need to know about each option. A new
 * option needs an entry here, a control in the options panel and its translations.
 */
export const SWITCHES = {
  webp: { flag: "--convert-webp", allowed: lossy, refusal: "webpLossless" },
  grayscale: { flag: "--grayscale", allowed: lossy, refusal: "invalidOption" },
  cover: { flag: "--preserve-cover", allowed: always, refusal: "invalidOption" },
  png: { flag: "--recompress-png", allowed: lossless, refusal: "invalidOption" },
  fonts: { flag: "--fonts", allowed: always, refusal: "invalidOption" },
  repair: {
    flag: "--repair",
    allowed: (preset) => preset !== "author",
    refusal: "invalidOption",
  },
  // Without --strict, a warning no longer stops the optimization.
  warnings: { flag: "--no-strict", allowed: always, refusal: "invalidOption" },
  keepFiles: { flag: "--no-clean", allowed: always, refusal: "invalidOption" },
} as const satisfies Record<string, { flag: string; allowed: PresetRule; refusal: UiKey }>;

export interface NumberRange {
  min: number;
  max: number;
  decimals: number;
  /** A value outside the range that has a meaning of its own. */
  also?: number;
}
export interface NumberRule extends NumberRange {
  parameter: string;
  flag: string;
  allowed: PresetRule;
  /** Converts the value shown in the page to the one of the command line. */
  toArgument?: (value: number) => number;
  /** Converts it back; a value that the page cannot show is then refused. */
  fromArgument?: (value: number) => number;
}
export const NUMBERS = {
  imageSize: {
    ...{ parameter: "size", flag: "--max-image-dim", allowed: lossy },
    ...{ min: 100, max: 10_000, decimals: 0, also: 0 },
  },
  targetSize: {
    ...{ parameter: "target", flag: "--target-size", allowed: lossy },
    ...{ min: 0.1, max: 2000, decimals: 1 },
  },
  jpgQuality: {
    ...{ parameter: "jpg", flag: "--jpg-quality", allowed: lossy },
    ...{ min: 1, max: 100, decimals: 0 },
  },
  pngQuality: {
    ...{ parameter: "pngquality", flag: "--png-quality", allowed: lossy },
    ...{ min: 0, max: 100, decimals: 0 },
    toArgument: (percent: number) => percent / 100,
    // 0.57 * 100 is not exactly 57.
    fromArgument: (quality: number) => Number((quality * 100).toFixed(6)),
  },
  minSsim: {
    ...{ parameter: "ssim", flag: "--min-image-ssim", allowed: lossy },
    ...{ min: 0, max: 1, decimals: 3 },
  },
  concurrency: {
    ...{ parameter: "images", flag: "--image-concurrency", allowed: always },
    ...{ min: 1, max: 64, decimals: 0 },
  },
  minutes: {
    ...{ parameter: "minutes", flag: "--validation-timeout", allowed: always },
    ...{ min: 1, max: 1440, decimals: 0 },
    toArgument: (minutes: number) => minutes * 60_000,
    fromArgument: (milliseconds: number) => Math.ceil(milliseconds / 60_000),
  },
} as const satisfies Record<string, NumberRule>;
export type NumberName = keyof typeof NUMBERS;

/** Options that follow the preset until the user decides. */
export const DECISIONS = {
  convertPng: { parameter: "jpeg", flag: "convert-png", allowed: lossy },
  lazyLoading: { parameter: "lazy", flag: "lazy-loading", allowed: always },
} as const satisfies Record<string, { parameter: string; flag: string; allowed: PresetRule }>;
export type DecisionName = keyof typeof DECISIONS;

export const TEXTS = {
  background: {
    ...{ parameter: "background", flag: "--png-background", allowed: lossy },
    isValid: (text: string) => /^#[0-9a-f]{6}$/.test(text),
  },
  labels: {
    ...{ parameter: "labels", flag: "--lang", allowed: author },
    isValid: (text: string) => LABEL_LANGUAGES.some((language) => language === text),
  },
  authorConfig: {
    ...{ parameter: "author", flag: "--author-config", allowed: author },
    isValid: isAuthorConfig,
  },
} as const satisfies Record<
  string,
  { parameter: string; flag: string; allowed: PresetRule; isValid: (text: string) => boolean }
>;

const switchNames = Object.keys(SWITCHES) as Array<keyof typeof SWITCHES>;
const numberNames = Object.keys(NUMBERS) as NumberName[];
const decisionNames = Object.keys(DECISIONS) as DecisionName[];
const textNames = Object.keys(TEXTS) as Array<keyof typeof TEXTS>;
/** Options that are absent until the user sets them. */
const VALUES = { ...NUMBERS, ...DECISIONS, ...TEXTS };
const valueNames = Object.keys(VALUES) as Array<keyof typeof VALUES>;

/** Options of the "Advanced settings" part of the page, besides those of the devices. */
export const ADVANCED = [
  ...(["jpgQuality", "pngQuality", "minSsim", "convertPng", "background"] as const),
  ...(["fonts", "repair", "lazyLoading", "labels", "authorConfig"] as const),
  ...(["concurrency", "minutes", "warnings", "keepFiles"] as const),
] satisfies Array<keyof UiOptions>;

/** File of the job directory that receives the author configuration. */
export const AUTHOR_CONFIG_FILE = "author-config.json";

export const NO_OPTIONS: UiOptions = {
  webp: false,
  grayscale: false,
  cover: false,
  png: false,
  fonts: false,
  repair: false,
  warnings: false,
  keepFiles: false,
};

/** A request that the interface never sends: `code` names the message to show. */
export class InvalidOption extends Error {
  readonly code: UiKey;
  constructor(code: UiKey) {
    super(code);
    this.code = code;
  }
}

/** Whether a number can be used for an option, with no more decimals than the page accepts. */
export function isValidNumber(name: NumberName, value: unknown): value is number {
  return isInRange(NUMBERS[name], value);
}
export function isInRange(rule: NumberRange, value: unknown): value is number {
  if (typeof value !== "number" || !Number.isFinite(value)) return false;
  if (value === rule.also) return true;
  return value >= rule.min && value <= rule.max && Number(value.toFixed(rule.decimals)) === value;
}

/** Only its shape: the server and the optimizer check the content. */
function isAuthorConfig(text: string): boolean {
  if (new TextEncoder().encode(text).length > MAX_AUTHOR_CONFIG) return false;
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null && !Array.isArray(value);
  } catch {
    return false;
  }
}

/** Whether an option can be used with a preset. */
export function isAllowed(name: keyof UiOptions, preset: Preset): boolean {
  return { ...SWITCHES, ...VALUES }[name].allowed(preset);
}

/** The options of a job, or of any object that carries some of them. */
export function pickOptions(source: Partial<UiOptions>): UiOptions {
  const options = { ...NO_OPTIONS };
  for (const name of switchNames) options[name] = source[name] ?? false;
  for (const name of valueNames)
    if (source[name] !== undefined) Object.assign(options, { [name]: source[name] });
  return options;
}

/** Options kept by a browser, maybe for another version: what is unknown today is dropped. */
export function restoreOptions(saved: Partial<Record<keyof UiOptions, unknown>>): UiOptions {
  const options = { ...NO_OPTIONS };
  for (const name of switchNames) options[name] = saved[name] === true;
  for (const name of valueNames) {
    const value = saved[name];
    const valid =
      name in NUMBERS
        ? isValidNumber(name as NumberName, value)
        : name in DECISIONS
          ? typeof value === "boolean"
          : typeof value === "string" && TEXTS[name as keyof typeof TEXTS].isValid(value);
    if (valid) Object.assign(options, { [name]: value });
  }
  return options;
}

/** Leaves out the options that have no effect with a preset, or with another option. */
export function allowedOptions(options: UiOptions, preset: Preset): UiOptions {
  const allowed = { ...options };
  for (const name of switchNames) allowed[name] &&= isAllowed(name, preset);
  for (const name of valueNames) if (!isAllowed(name, preset)) delete allowed[name];
  // The color only serves the conversion to JPEG.
  if (allowed.convertPng === false) delete allowed.background;
  return allowed;
}

const toBase64Url = (text: string): string =>
  btoa(String.fromCharCode(...new TextEncoder().encode(text)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
function fromBase64Url(text: string): string {
  if (!/^[\w-]+$/.test(text)) throw new InvalidOption("invalidOption");
  try {
    const bytes = atob(text.replaceAll("-", "+").replaceAll("_", "/"));
    return new TextDecoder("utf-8", { fatal: true }).decode(
      Uint8Array.from(bytes, (character) => character.charCodeAt(0))
    );
  } catch {
    throw new InvalidOption("invalidOption");
  }
}

/** Query string of an upload, starting with "&"; empty without options. */
export function optionsQuery(options: UiOptions): string {
  const { authorConfig, background } = options;
  return [
    ...switchNames.filter((name) => options[name]).map((name) => `&${name}=1`),
    ...numberNames
      .filter((name) => options[name] !== undefined)
      .map((name) => `&${NUMBERS[name].parameter}=${options[name]}`),
    ...decisionNames
      .filter((name) => options[name] !== undefined)
      .map((name) => `&${DECISIONS[name].parameter}=${options[name] ? 1 : 0}`),
    ...(background ? [`&${TEXTS.background.parameter}=${background.slice(1)}`] : []),
    ...(options.labels ? [`&${TEXTS.labels.parameter}=${options.labels}`] : []),
    ...(authorConfig ? [`&${TEXTS.authorConfig.parameter}=${toBase64Url(authorConfig)}`] : []),
  ].join("");
}

/** Reads a parameter that is absent or given once. */
function readOnce(query: URLSearchParams, name: string): string | undefined {
  const values = query.getAll(name);
  if (values.length > 1) throw new InvalidOption("invalidOption");
  return values[0];
}

/** Reads a parameter that is either absent or "1". */
export function readSwitch(query: URLSearchParams, name: string): boolean {
  const value = readOnce(query, name);
  if (value !== undefined && value !== "1") throw new InvalidOption("invalidOption");
  return value === "1";
}

/** Reads the options of an upload; refuses unknown values and what the preset excludes. */
export function readOptions(
  query: URLSearchParams,
  preset: Preset,
  /** Analyses and EPUBCheck checks only use the time limit, but still refuse invalid values. */
  optimizing = true
): UiOptions {
  const options = { ...NO_OPTIONS };
  for (const name of numberNames) {
    const text = readOnce(query, NUMBERS[name].parameter);
    if (text === undefined) continue;
    const value = Number(text);
    if (String(value) !== text || !isValidNumber(name, value))
      throw new InvalidOption("invalidOption");
    options[name] = value;
  }
  for (const name of decisionNames) {
    const text = readOnce(query, DECISIONS[name].parameter);
    if (text === undefined) continue;
    if (text !== "0" && text !== "1") throw new InvalidOption("invalidOption");
    options[name] = text === "1";
  }
  for (const name of textNames) {
    let text = readOnce(query, TEXTS[name].parameter);
    if (text === undefined) continue;
    if (name === "background") text = "#" + text;
    if (name === "authorConfig") text = fromBase64Url(text);
    if (!TEXTS[name].isValid(text)) throw new InvalidOption("invalidOption");
    Object.assign(options, { [name]: text });
  }
  for (const name of valueNames)
    if (options[name] !== undefined && !isAllowed(name, preset))
      throw new InvalidOption("invalidOption");
  if (options.background && options.convertPng === false) throw new InvalidOption("invalidOption");
  for (const name of switchNames) options[name] = readSwitch(query, name);
  if (!optimizing) return timeLimit(options);
  for (const name of switchNames)
    if (options[name] && !isAllowed(name, preset)) throw new InvalidOption(SWITCHES[name].refusal);
  return options;
}

/** The only option that also applies to analyses and EPUBCheck checks. */
export function timeLimit({ minutes }: UiOptions): UiOptions {
  return { ...NO_OPTIONS, ...(minutes === undefined ? {} : { minutes }) };
}

/** Command-line arguments that apply the options, after the defaults of the interface. */
export function optionArguments(options: Partial<UiOptions>): string[] {
  return [
    ...switchNames.filter((name) => options[name]).map((name) => SWITCHES[name].flag),
    ...numberNames.flatMap((name) => {
      const rule: NumberRule = NUMBERS[name];
      const value = options[name];
      return value === undefined ? [] : [rule.flag, String(rule.toArgument?.(value) ?? value)];
    }),
    ...decisionNames.flatMap((name) => {
      const value = options[name];
      return value === undefined ? [] : [`--${value ? "" : "no-"}${DECISIONS[name].flag}`];
    }),
    ...(options.background ? [TEXTS.background.flag, options.background] : []),
    ...(options.labels ? [TEXTS.labels.flag, options.labels] : []),
    ...(options.authorConfig ? [TEXTS.authorConfig.flag, AUTHOR_CONFIG_FILE] : []),
  ];
}
