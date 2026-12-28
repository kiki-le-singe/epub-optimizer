import type { Preset } from "../types.js";
import type { UiKey } from "./translations.js";

/**
 * Longest image side the interface offers besides the preset's own limit (1600 pixels),
 * in pixels; 0 keeps the original dimensions.
 */
export const IMAGE_SIZES = [1200, 0] as const;
/** Maximum book sizes the interface offers, in megabytes (1 MB = 1,000,000 bytes). */
export const TARGET_SIZES = [50, 25, 15, 10, 5] as const;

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
  /** Longest image side; undefined keeps the preset's limit. */
  imageSize?: (typeof IMAGE_SIZES)[number];
  /** Best-effort maximum size in megabytes. */
  targetSize?: (typeof TARGET_SIZES)[number];
}

type PresetRule = (preset: Preset) => boolean;
const always: PresetRule = () => true;
const lossless: PresetRule = (preset) => preset === "lossless";
const lossy: PresetRule = (preset) => preset !== "lossless";

/**
 * What the page, the local server and the optimizer need to know about each option. A new
 * option needs an entry here, a control in OptionsPanel and its translations.
 */
const SWITCHES = {
  webp: { flag: "--convert-webp", allowed: lossy, refusal: "webpLossless" },
  grayscale: { flag: "--grayscale", allowed: lossy, refusal: "invalidOption" },
  cover: { flag: "--preserve-cover", allowed: always, refusal: "invalidOption" },
  png: { flag: "--recompress-png", allowed: lossless, refusal: "invalidOption" },
} as const satisfies Record<string, { flag: string; allowed: PresetRule; refusal: UiKey }>;
const CHOICES = {
  imageSize: { parameter: "size", flag: "--max-image-dim", allowed: lossy, values: IMAGE_SIZES },
  targetSize: { parameter: "target", flag: "--target-size", allowed: lossy, values: TARGET_SIZES },
} as const satisfies Record<
  string,
  { parameter: string; flag: string; allowed: PresetRule; values: readonly number[] }
>;
const switchNames = Object.keys(SWITCHES) as Array<keyof typeof SWITCHES>;
const choiceNames = Object.keys(CHOICES) as Array<keyof typeof CHOICES>;

export const NO_OPTIONS: UiOptions = { webp: false, grayscale: false, cover: false, png: false };

/** A request that the interface never sends: `code` names the message to show. */
export class InvalidOption extends Error {
  readonly code: UiKey;
  constructor(code: UiKey) {
    super(code);
    this.code = code;
  }
}

/** Whether an option can be used with a preset. */
export function isAllowed(name: keyof UiOptions, preset: Preset): boolean {
  return { ...SWITCHES, ...CHOICES }[name].allowed(preset);
}

/** The options of a job, or of any object that carries some of them. */
export function pickOptions(source: Partial<UiOptions>): UiOptions {
  const { webp = false, grayscale = false, cover = false, png = false } = source;
  const { imageSize, targetSize } = source;
  return { webp, grayscale, cover, png, imageSize, targetSize };
}

/** Options kept by a browser, maybe for another version: what is unknown today is dropped. */
export function restoreOptions(saved: Partial<Record<keyof UiOptions, unknown>>): UiOptions {
  const options = { ...NO_OPTIONS };
  for (const name of switchNames) options[name] = saved[name] === true;
  options.imageSize = IMAGE_SIZES.find((value) => value === saved.imageSize);
  options.targetSize = TARGET_SIZES.find((value) => value === saved.targetSize);
  return options;
}

/** Leaves out the options that a preset does not support. */
export function allowedOptions(options: UiOptions, preset: Preset): UiOptions {
  const allowed = { ...options };
  for (const name of switchNames) allowed[name] &&= isAllowed(name, preset);
  for (const name of choiceNames) if (!isAllowed(name, preset)) delete allowed[name];
  return allowed;
}

/** Query string of an upload, starting with "&"; empty without options. */
export function optionsQuery(options: UiOptions): string {
  return [
    ...switchNames.filter((name) => options[name]).map((name) => `&${name}=1`),
    ...choiceNames
      .filter((name) => options[name] !== undefined)
      .map((name) => `&${CHOICES[name].parameter}=${options[name]}`),
  ].join("");
}

/** Reads a parameter that is either absent or "1". */
export function readSwitch(query: URLSearchParams, name: string): boolean {
  const values = query.getAll(name);
  if (values.length > 1 || (values.length === 1 && values[0] !== "1"))
    throw new InvalidOption("invalidOption");
  return values.length === 1;
}

/** Reads the options of an upload; refuses unknown values and what the preset excludes. */
export function readOptions(
  query: URLSearchParams,
  preset: Preset,
  /** Analyses and EPUBCheck checks ignore the options, but still refuse invalid values. */
  optimizing = true
): UiOptions {
  const options = { ...NO_OPTIONS };
  const readChoice = <T extends number>(
    { parameter, allowed }: { parameter: string; allowed: PresetRule },
    values: readonly T[]
  ): T | undefined => {
    const given = query.getAll(parameter);
    if (given.length === 0) return undefined;
    const found = values.find((value) => String(value) === given[0]);
    if (given.length > 1 || found === undefined || !allowed(preset))
      throw new InvalidOption("invalidOption");
    return found;
  };
  options.imageSize = readChoice(CHOICES.imageSize, IMAGE_SIZES);
  options.targetSize = readChoice(CHOICES.targetSize, TARGET_SIZES);
  for (const name of switchNames) options[name] = readSwitch(query, name);
  if (!optimizing) return { ...NO_OPTIONS };
  for (const name of switchNames)
    if (options[name] && !isAllowed(name, preset)) throw new InvalidOption(SWITCHES[name].refusal);
  return options;
}

/** Command-line arguments that apply the options. */
export function optionArguments(options: Partial<UiOptions>): string[] {
  return [
    ...switchNames.filter((name) => options[name]).map((name) => SWITCHES[name].flag),
    ...choiceNames.flatMap((name) =>
      options[name] === undefined ? [] : [CHOICES[name].flag, String(options[name])]
    ),
  ];
}
