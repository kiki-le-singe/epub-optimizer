import { describe, expect, it } from "vitest";
import { parseArguments } from "../cli.js";
import type { Preset } from "../types.js";
import {
  allowedOptions,
  AUTHOR_CONFIG_FILE,
  deviceOf,
  DEVICES,
  LABEL_LANGUAGES,
  NO_OPTIONS,
  optionArguments,
  optionsQuery,
  pickOptions,
  readOptions,
  restoreOptions,
  timeLimit,
  type UiOptions,
} from "./options.js";

const lossy: UiOptions = {
  ...NO_OPTIONS,
  webp: true,
  grayscale: true,
  cover: true,
  fonts: true,
  repair: true,
  warnings: true,
  imageSize: 0,
  targetSize: 12.5,
  jpgQuality: 85,
  pngQuality: 90,
  minSsim: 0.985,
  concurrency: 4,
  minutes: 60,
  convertPng: true,
  lazyLoading: true,
  background: "#fafafa",
};
const lossless: UiOptions = {
  ...NO_OPTIONS,
  cover: true,
  png: true,
  fonts: true,
  repair: true,
  warnings: true,
  concurrency: 4,
  minutes: 60,
  lazyLoading: true,
};
const authorConfig = JSON.stringify({ summaryHref: "sommaire-été.xhtml", chapterClasses: ["p6"] });
const author: UiOptions = {
  ...NO_OPTIONS,
  convertPng: false,
  lazyLoading: false,
  labels: "en",
  authorConfig,
};
const read = (text: string, preset: Preset = "balanced", optimizing = true) =>
  readOptions(new URLSearchParams(text), preset, optimizing);
const sent: Array<[Preset, UiOptions]> = [
  ["balanced", lossy],
  ["lossless", lossless],
  ["author", author],
];

describe("options of the local interface", () => {
  it("restores kept options, without the values this version does not know", () => {
    for (const [, options] of sent)
      expect(restoreOptions(JSON.parse(JSON.stringify(options)))).toEqual(options);
    expect(restoreOptions({})).toEqual(NO_OPTIONS);
    expect(
      restoreOptions({
        webp: "true",
        grayscale: 1,
        cover: true,
        png: null,
        imageSize: 50,
        targetSize: "25",
        jpgQuality: 101,
        minSsim: Number.NaN,
        concurrency: 1.5,
        convertPng: "no",
        background: "red",
        labels: "it",
        authorConfig: "[]",
        ...{ removed: true },
      })
    ).toEqual({ ...NO_OPTIONS, cover: true });
  });

  it("sends to the server exactly what the page chose", () => {
    for (const [preset, options] of sent) {
      expect(allowedOptions(options, preset)).toEqual(options);
      expect(read(optionsQuery(options), preset)).toEqual(options);
    }
    expect(optionsQuery({ ...NO_OPTIONS, webp: true, imageSize: 0, convertPng: false })).toBe(
      "&webp=1&size=0&jpeg=0"
    );
    expect(optionsQuery(NO_OPTIONS)).toBe("");
    expect(read("")).toEqual(NO_OPTIONS);
  });

  it("recognizes the device that the image settings suit", () => {
    for (const [device, settings] of Object.entries(DEVICES)) {
      const options = pickOptions(settings);
      expect(deviceOf(options), device).toBe(device);
      // The other settings do not matter, and the server accepts these ones.
      expect(deviceOf({ ...options, webp: true, jpgQuality: 85 }), device).toBe(device);
      expect(read(optionsQuery(options)), device).toEqual(options);
    }
    expect(deviceOf(NO_OPTIONS)).toBe("any");
    expect(deviceOf({ ...NO_OPTIONS, imageSize: 0 })).toBeUndefined();
    expect(deviceOf({ ...NO_OPTIONS, imageSize: 1200, grayscale: true })).toBeUndefined();
  });

  it("turns them into command-line options", () => {
    const [preserve, fonts, repair] = ["--preserve-cover", "--fonts", "--repair"];
    expect(optionArguments(lossy).join(" ")).toBe(
      `--convert-webp --grayscale ${preserve} ${fonts} ${repair} --no-strict --max-image-dim 0 ` +
        "--target-size 12.5 --jpg-quality 85 --png-quality 0.9 --min-image-ssim 0.985 " +
        "--image-concurrency 4 --validation-timeout 3600000 --convert-png --lazy-loading " +
        "--png-background #fafafa"
    );
    expect(optionArguments(author)).toEqual([
      ...["--no-convert-png", "--no-lazy-loading", "--lang", "en"],
      ...["--author-config", AUTHOR_CONFIG_FILE],
    ]);
    expect(optionArguments({})).toEqual([]);
  });

  it("is understood by the command line, for every preset", async () => {
    const { argv } = process;
    try {
      for (const [preset, options] of sent) {
        process.argv = ["node", "cli", "-i", "a.epub", "-o", "b.epub", "--strict"];
        process.argv.push("--preset", preset, ...optionArguments(options));
        const args = await parseArguments();
        expect(args.strict).toBe(!options.warnings);
        expect(args.jpgQuality).toBe(options.jpgQuality ?? 70);
        expect(args.pngQuality).toBe((options.pngQuality ?? 60) / 100);
        expect(args.minImageSsim).toBe(options.minSsim ?? 0.85);
        expect(args.validationTimeout).toBe((options.minutes ?? 2) * 60_000);
        expect(args.lazyLoading).toBe(options.lazyLoading);
        expect(args.convertPng).toBe(options.convertPng ?? preset !== "lossless");
        expect(args.pngBackground).toBe(options.background);
        expect(args.lang).toBe(options.labels ?? LABEL_LANGUAGES[0]);
      }
    } finally {
      process.argv = argv;
    }
  });

  it("leaves out what has no effect, without forgetting the choices", () => {
    const all: UiOptions = { ...lossy, png: true, labels: "en", authorConfig };
    expect(allowedOptions(all, "lossless")).toEqual(lossless);
    expect(allowedOptions(all, "balanced")).toEqual(lossy);
    expect(allowedOptions(all, "author").repair).toBe(false);
    expect(allowedOptions({ ...lossy, convertPng: false }, "balanced").background).toBeUndefined();
    expect(all.png).toBe(true);
  });

  it("refuses what the page never sends", () => {
    for (const text of [
      ...["webp=yes", "webp=1&webp=1", "png=1", "size=99", "size=", "size=1e3", "size=10001"],
      ...["target=0", "target=26.55", "target=2001", "jpg=0", "jpg=101", "jpg=70.5", "ssim=1.1"],
      ...["images=65", "minutes=0", "jpeg=yes", "background=red", "background=fff"],
      ...["background=ffffff&jpeg=0", "labels=en", "author=e30", "ssim=-0"],
    ])
      expect(() => read(text), text).toThrow(expect.objectContaining({ code: "invalidOption" }));
    for (const text of ["size=1200", "target=25", "grayscale=1", "jpg=80", "background=ffffff"])
      expect(() => read(text, "lossless"), text).toThrow(
        expect.objectContaining({ code: "invalidOption" })
      );
    for (const text of ["repair=1", "labels=it", "author=!", "author=W10", "author=_w"])
      expect(() => read(text, "author"), text).toThrow(
        expect.objectContaining({ code: "invalidOption" })
      );
    expect(() => read("webp=1", "lossless")).toThrow(
      expect.objectContaining({ code: "webpLossless" })
    );
  });

  it("keeps only the time limit for an analysis or a check", () => {
    expect(read("webp=1&target=25&minutes=30", "balanced", false)).toEqual({
      ...NO_OPTIONS,
      minutes: 30,
    });
    expect(timeLimit(lossless)).toEqual({ ...NO_OPTIONS, minutes: 60 });
    expect(() => read("webp=yes", "balanced", false)).toThrow();
  });

  it("reads the options back from a job", () => {
    expect(pickOptions({})).toEqual(NO_OPTIONS);
    for (const [, options] of sent) {
      expect(pickOptions({ ...options, id: "x" } as UiOptions)).toEqual(options);
      expect(pickOptions({ ...options, id: "x" } as UiOptions)).not.toHaveProperty("id");
    }
  });
});
