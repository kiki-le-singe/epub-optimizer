import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { parseArguments } from "../cli.js";
import type { Preset } from "../types.js";
import { AUTHOR_CONFIG_FILE, NO_OPTIONS, optionArguments, type UiOptions } from "./options.js";
import { readSettingsFile, writeSettingsFile } from "./settings-file.js";

const argv = process.argv;
let directory: string;
beforeEach(async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), "epub-settings-file-"));
});
afterEach(async () => {
  process.argv = argv;
  await fs.rm(directory, { recursive: true, force: true });
});
const parse = async (args: string[]) => {
  process.argv = ["node", "cli", "book.epub", ...args];
  const { temp, config, ...parsed } = (await parseArguments()) as unknown as Record<
    string,
    unknown
  >;
  expect(typeof temp).toBe("string");
  // Its short name holds the same random directory.
  delete parsed.t;
  return { config, parsed };
};

const everything: UiOptions = {
  ...NO_OPTIONS,
  ...{ webp: true, grayscale: true, cover: true, fonts: true, repair: true, warnings: true },
  ...{ keepFiles: true, imageSize: 0, targetSize: 12.5, jpgQuality: 85, pngQuality: 57 },
  ...{ minSsim: 0.985, concurrency: 4, minutes: 60, convertPng: true, lazyLoading: false },
  background: "#fafafa",
};
const cases: Array<[Preset, UiOptions]> = [
  ["balanced", NO_OPTIONS],
  ["balanced", everything],
  ["lossless", { ...NO_OPTIONS, png: true, cover: true, lazyLoading: true }],
  ["author", { ...NO_OPTIONS, labels: "en", convertPng: false }],
];

it.each(cases)(
  "gives the command line the same settings as the page: %s %#",
  async (preset, options) => {
    const file = path.join(directory, "settings.json");
    const text = writeSettingsFile(preset, options);
    await fs.writeFile(file, text);
    const fromFile = await parse(["--config", file]);
    const fromPage = await parse([
      ...["--preset", preset],
      ...(options.warnings ? [] : ["--strict"]),
      ...(options.keepFiles ? [] : ["--clean"]),
      ...optionArguments(options),
    ]);
    expect(fromFile.config).toBe(file);
    expect(fromFile.parsed).toEqual(fromPage.parsed);
    // The page finds everything again, and leaves nothing aside.
    expect(readSettingsFile(text, true)).toEqual({ preset, options, unused: [] });
  }
);

it("leaves the author configuration out: the command line needs the path of its file", () => {
  const text = writeSettingsFile("author", { ...NO_OPTIONS, authorConfig: "{}" });
  expect(text).not.toContain("author-config");
  expect(text).not.toContain(AUTHOR_CONFIG_FILE);
});

it("reads a file written for the command line and names what the page cannot use", () => {
  const file = {
    ...{
      input: "book.epub",
      watch: "inbox",
      profile: true,
      preset: "lossless",
      "png-quality": 0.8,
    },
    ...{
      "png-background": "#FFFFFF",
      "validation-timeout": 90_000,
      "jpg-quality": 0,
      clean: false,
    },
    ...{ "max-image-dim": "large", strict: false, "author-config": "author.json", lang: "it" },
  };
  expect(readSettingsFile(JSON.stringify(file), false)).toEqual({
    preset: "lossless",
    options: {
      ...NO_OPTIONS,
      ...{ pngQuality: 80, background: "#ffffff", minutes: 2, warnings: true },
    },
    unused: [
      ...["input", "watch", "profile", "jpg-quality", "clean", "max-image-dim", "author-config"],
      "lang",
    ],
  });
  expect(readSettingsFile("{}", true)).toEqual({
    preset: "balanced",
    options: NO_OPTIONS,
    unused: [],
  });
  expect(readSettingsFile('{"preset":"fast"}', true)?.unused).toEqual(["preset"]);
});

it.each(["", "[]", "null", '"text"', '{"unknown":1}', '{"__proto__":{"preset":"author"}}'])(
  "refuses a file that --config would refuse: %s",
  (text) => {
    expect(readSettingsFile(text, true)).toBeUndefined();
  }
);
