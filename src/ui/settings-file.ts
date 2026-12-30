import type { Preset } from "../types.js";
import { CONFIG_BOOLEANS, CONFIG_NUMBERS, CONFIG_STRINGS } from "../utils/cli-config-keys.js";
import {
  DECISIONS,
  DEFAULT_PRESET,
  NUMBERS,
  PRESETS,
  restoreOptions,
  SWITCHES,
  TEXTS,
  type NumberRule,
  type UiOptions,
} from "./options.js";

/** Name offered for the settings file, which the command line reads with --config. */
export const SETTINGS_FILE = "epub-optimizer-settings.json";
/** The command line refuses a longer file. */
export const MAX_SETTINGS_FILE = 65_536;

interface Entry {
  name: keyof UiOptions;
  /** Value for the command line; undefined leaves the key out. */
  write: (options: UiOptions) => unknown;
  /** Value for the page, which checks it afterwards. */
  read: (value: unknown) => unknown;
}
const same = (name: keyof UiOptions): Entry => ({
  name,
  write: (options) => options[name],
  read: (value) => value,
});

/** What the page and the command line call the same setting. */
const ENTRIES = new Map<string, Entry>();
for (const [name, { flag }] of Object.entries(SWITCHES)) {
  const option = name as keyof typeof SWITCHES;
  const negative = flag.startsWith("--no-");
  ENTRIES.set(flag.slice(negative ? "--no-".length : 2), {
    name: option,
    // Switches that are off say nothing; the other ones differ from the command line.
    write: (options) => (negative ? !options[option] : options[option] || undefined),
    read: (value) => (typeof value === "boolean" ? value !== negative : undefined),
  });
}
for (const [name, rule] of Object.entries(NUMBERS) as Array<[keyof typeof NUMBERS, NumberRule]>)
  ENTRIES.set(rule.flag.slice(2), {
    name,
    write: ({ [name]: value }) =>
      value === undefined ? undefined : (rule.toArgument?.(value) ?? value),
    read: (value) => (typeof value === "number" ? (rule.fromArgument?.(value) ?? value) : value),
  });
for (const [name, { flag }] of Object.entries(DECISIONS))
  ENTRIES.set(flag, same(name as keyof typeof DECISIONS));
ENTRIES.set(TEXTS.labels.flag.slice(2), same("labels"));
ENTRIES.set(TEXTS.background.flag.slice(2), {
  ...same("background"),
  read: (value) => (typeof value === "string" ? value.toLowerCase() : value),
});

/**
 * The settings as a file for this page or for --config. The author configuration stays out: the
 * command line expects the path of its file, which a page does not know.
 */
export function writeSettingsFile(preset: Preset, options: UiOptions): string {
  const values = [...ENTRIES].map(([key, { write }]) => [key, write(options)]);
  return JSON.stringify({ preset, ...Object.fromEntries(values) }, null, 2) + "\n";
}

export interface SettingsFile {
  preset: Preset;
  options: UiOptions;
  /** Keys of the command line that have no use here, such as the path of a book. */
  unused: string[];
}

/** Reads a --config file; undefined when it is not one, as the command line would say. */
export function readSettingsFile(
  text: string,
  /** Whether the page can keep the working files. */
  canKeepFiles: boolean
): SettingsFile | undefined {
  let content: unknown;
  try {
    content = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof content !== "object" || content === null || Array.isArray(content)) return undefined;
  const values = Object.entries(content);
  const known = [CONFIG_STRINGS, CONFIG_NUMBERS, CONFIG_BOOLEANS];
  if (!values.every(([key]) => known.some((keys) => keys.has(key)))) return undefined;

  const preset = PRESETS.find((name) =>
    values.some(([key, value]) => key === "preset" && value === name)
  );
  const found = values.map(([key, value]) => {
    const entry = ENTRIES.get(key);
    return { key, name: entry?.name, value: entry?.read(value) };
  });
  const options = restoreOptions(
    Object.fromEntries(found.flatMap(({ name, value }) => (name ? [[name, value]] : [])))
  );
  if (!canKeepFiles) options.keepFiles = false;
  const isUsed = ({ key, name, value }: (typeof found)[number]): boolean =>
    key === "preset" ? preset !== undefined : name !== undefined && options[name] === value;
  return {
    preset: preset ?? DEFAULT_PRESET,
    options,
    unused: found.filter((item) => !isUsed(item)).map(({ key }) => key),
  };
}
