import { describe, expect, it } from "vitest";
import { describeTargetSize, resolveTargetSize } from "./target-size.js";

describe("target size", () => {
  it("reads decimal megabytes", () => {
    expect(resolveTargetSize({})).toBeUndefined();
    expect(resolveTargetSize({ targetSize: 25, preset: "balanced" })).toBe(25_000_000);
    expect(resolveTargetSize({ targetSize: 1.5, preset: "author" })).toBe(1_500_000);
    // These products are slightly below the whole number in floating point.
    expect(resolveTargetSize({ targetSize: 1.005 })).toBe(1_005_000);
    expect(resolveTargetSize({ targetSize: 0.127627 })).toBe(127_627);
  });

  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY, "25", [10, 25]])(
    "refuses %j",
    (targetSize) => {
      expect(() => resolveTargetSize({ targetSize })).toThrow("positive number of megabytes");
    }
  );

  it("refuses the lossless preset, which has nothing to reduce", () => {
    expect(() => resolveTargetSize({ targetSize: 25, preset: "lossless" })).toThrow("lossless");
    expect(() => resolveTargetSize({ targetSize: 25, lossless: true })).toThrow("lossless");
  });

  it("says plainly whether the size was reached", () => {
    const attempts = [
      { maxImageDim: 1600, outputBytes: 8_710_000 },
      { maxImageDim: 1200, outputBytes: 5_270_000 },
    ];
    expect(
      describeTargetSize({ bytes: 6_000_000, reached: true, maxImageDim: 1200, attempts })
    ).toBe("Target size reached: 5.27 MB for 6.00 MB requested (image limit: 1200 pixels).");
    expect(
      describeTargetSize({
        bytes: 1_000_000,
        reached: false,
        maxImageDim: 0,
        attempts: attempts.slice(0, 1),
      })
    ).toContain("not reached: 8.71 MB for 1.00 MB requested.");
    const missed = { bytes: 1_000_000, reached: false, maxImageDim: 1200, attempts };
    expect(describeTargetSize(missed)).toContain("lightest version that keeps images readable");
    expect(describeTargetSize({ ...missed, webpSuggested: true })).toBe(
      "Target size not reached: 5.27 MB for 1.00 MB requested. This is the lightest version without WebP images (image limit: 1200 pixels). --convert-webp may reduce it further, but older e-readers may not display WebP."
    );
  });
});
