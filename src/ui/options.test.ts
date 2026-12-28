import { describe, expect, it } from "vitest";
import {
  allowedOptions,
  NO_OPTIONS,
  optionArguments,
  optionsQuery,
  pickOptions,
  readOptions,
  restoreOptions,
  type UiOptions,
} from "./options.js";

const lossy: UiOptions = {
  webp: true,
  grayscale: true,
  cover: true,
  png: false,
  imageSize: 0,
  targetSize: 25,
};
const lossless: UiOptions = { webp: false, grayscale: false, cover: true, png: true };
const read = (text: string, preset: "balanced" | "lossless" = "balanced", optimizing = true) =>
  readOptions(new URLSearchParams(text), preset, optimizing);

describe("options of the local interface", () => {
  it("restores kept options, without the values this version does not know", () => {
    for (const options of [lossy, lossless])
      expect(restoreOptions(JSON.parse(JSON.stringify(options)))).toEqual(options);
    expect(restoreOptions({})).toEqual(NO_OPTIONS);
    expect(
      restoreOptions({
        webp: "true",
        grayscale: 1,
        cover: true,
        png: null,
        imageSize: 1234,
        targetSize: "25",
        ...{ removed: true },
      })
    ).toEqual({ ...NO_OPTIONS, cover: true });
  });
  it("sends to the server exactly what the page chose", () => {
    expect(optionsQuery(lossy)).toBe("&webp=1&grayscale=1&cover=1&size=0&target=25");
    expect(read(optionsQuery(lossy))).toEqual(lossy);
    expect(optionsQuery(lossless)).toBe("&cover=1&png=1");
    expect(read(optionsQuery(lossless), "lossless")).toEqual(lossless);
    expect(optionsQuery(NO_OPTIONS)).toBe("");
    expect(read("")).toEqual(NO_OPTIONS);
  });

  it("turns them into command-line options", () => {
    expect(optionArguments(lossy)).toEqual([
      "--convert-webp",
      "--grayscale",
      "--preserve-cover",
      "--max-image-dim",
      "0",
      "--target-size",
      "25",
    ]);
    expect(optionArguments(lossless)).toEqual(["--preserve-cover", "--recompress-png"]);
    expect(optionArguments({})).toEqual([]);
  });

  it("leaves out what the preset does not support, without forgetting the choices", () => {
    const all: UiOptions = { ...lossy, png: true };
    expect(allowedOptions(all, "lossless")).toEqual(lossless);
    expect(allowedOptions(all, "author")).toEqual(lossy);
    expect(all).toEqual({ ...lossy, png: true });
  });

  it("refuses what the page never sends, and ignores options of other modes", () => {
    for (const text of ["webp=yes", "webp=1&webp=1", "png=1", "size=900", "size=", "target=26"])
      expect(() => read(text), text).toThrow(expect.objectContaining({ code: "invalidOption" }));
    for (const text of ["size=1200", "target=25", "grayscale=1"])
      expect(() => read(text, "lossless"), text).toThrow(
        expect.objectContaining({ code: "invalidOption" })
      );
    expect(() => read("webp=1", "lossless")).toThrow(
      expect.objectContaining({ code: "webpLossless" })
    );
    expect(read("webp=1&target=25", "balanced", false)).toEqual(NO_OPTIONS);
    expect(() => read("webp=yes", "balanced", false)).toThrow();
  });

  it("reads the options back from a job", () => {
    expect(pickOptions({})).toEqual(NO_OPTIONS);
    expect(pickOptions({ ...lossy, id: "x" } as UiOptions)).toEqual(lossy);
    expect(pickOptions({ ...lossy, id: "x" } as UiOptions)).not.toHaveProperty("id");
  });
});
