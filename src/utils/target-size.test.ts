import { describe, expect, it } from "vitest";
import {
  describeTargetSize,
  nextImageLimit,
  resolveTargetSize,
  type BookVersion,
} from "./target-size.js";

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
        maxImageDim: 1600,
        attempts: attempts.slice(0, 1),
      })
    ).toContain("not reached: 8.71 MB for 1.00 MB requested.");
    // A lighter version was tried first: the sentence is about the one that was kept.
    const lighterFirst = [attempts[0]!, { maxImageDim: 800, outputBytes: 2_570_000 }, attempts[1]!];
    expect(
      describeTargetSize({
        bytes: 6_000_000,
        reached: true,
        maxImageDim: 1200,
        attempts: lighterFirst,
      })
    ).toContain("reached: 5.27 MB for 6.00 MB requested (image limit: 1200 pixels)");
    const missed = { bytes: 1_000_000, reached: false, maxImageDim: 1200, attempts };
    expect(describeTargetSize(missed)).toContain("lightest version that keeps images readable");
    expect(describeTargetSize({ ...missed, webpSuggested: true })).toBe(
      "Target size not reached: 5.27 MB for 1.00 MB requested. This is the lightest version without WebP images (image limit: 1200 pixels). --convert-webp may reduce it further, but older e-readers may not display WebP."
    );
  });
});

describe("image limits to try", () => {
  type Sizes = Record<number, number | "refused"> & { side?: number; original?: number };
  /** Follows the tries of a book whose images, in megabytes, are given for each limit. */
  const follow = (targetBytes: number, images: Sizes[], first = 1600, longest = 3000) => {
    const version = (limit: number): BookVersion => {
      const entries = images.map((sizes, index) => {
        const size = sizes[limit]!;
        const guarded = size === "refused";
        // An image refused by the quality guard keeps its original file and dimensions.
        const bytes = guarded ? (sizes.original ?? 20) : size;
        const side = sizes.side ?? longest;
        const image = { longest: guarded || !limit ? side : Math.min(limit, side), bytes, guarded };
        return [`image-${index}.jpg`, image] as const;
      });
      const outputBytes = entries.reduce((total, [, { bytes }]) => total + bytes, 0);
      return { maxImageDim: limit, outputBytes, images: new Map(entries) };
    };
    const versions = [version(first)];
    for (;;) {
      const limit = nextImageLimit(versions, targetBytes);
      if (limit === undefined) return versions.slice(1).map(({ maxImageDim }) => maxImageDim);
      versions.push(version(limit));
      expect(versions.length).toBeLessThan(6);
    }
  };
  const usual: Sizes = { 0: 20, 1600: 8.7, 1200: 5.3, 1000: 3.8, 800: 2.6 };

  it.each([
    ["nothing when the usual result fits", 9, []],
    ["the next limit when it should be enough", 6, [1200]],
    ["a larger limit once a smaller one fits", 4, [1000, 1200]],
    ["the smallest limit, then the one above", 3, [800, 1000]],
    ["the smallest limit only when the target is out of reach", 1, [800]],
    ["one more limit when the estimate was too optimistic", 3.6, [1000, 800]],
  ])("tries %s", (_name, targetBytes, expected) => {
    expect(follow(targetBytes, [usual])).toEqual(expected);
  });

  it("starts from the original dimensions, and skips limits that change nothing", () => {
    expect(follow(1, [usual], 0)).toEqual([800]);
    expect(follow(10, [usual], 0)).toEqual([1600]);
    expect(follow(1, [usual], 0, 700)).toEqual([]);
    expect(follow(1, [usual], 800)).toEqual([]);
  });

  it("tries every limit in order when the quality guard blurs the trend", () => {
    const detailed: Sizes = { 1600: 8.6, 1200: 4, 1000: 9.3, 800: "refused" };
    // 1200 pixels is the best version, although 800 pixels gives a much heavier book.
    expect(follow(1, [detailed])).toEqual([800, 1200, 1000]);
    // 1000 pixels misses because of the guard, which says nothing about 1200 pixels.
    const uneven: Sizes = { 1600: 8.6, 1200: 4.4, 1000: "refused", 800: 2 };
    expect(follow(4.5, [uneven])).toEqual([1000, 1200]);
  });

  it("does not count on images barely larger than the limit to outweigh a refused one", () => {
    const near: Sizes = { side: 850, 1600: 8, 1200: 8, 1000: 8, 800: 7 };
    const detailed: Sizes = {
      side: 1500,
      original: 1.5,
      1600: "refused",
      1200: "refused",
      1000: 0.2,
    };
    // 800 pixels gives 8.5 MB and 1000 pixels 8.2 MB.
    expect(follow(8.3, [near, { ...detailed, 800: "refused" }])).toEqual([800, 1200, 1000]);
  });

  it("ignores a refused image that weighs little next to the others", () => {
    const small: Sizes = { 1600: 0.3, 1200: 0.4, 1000: 0.4, 800: 0.4 };
    expect(follow(1, [usual, small])).toEqual([800]);
    const large: Sizes = { 1600: 0.9, 1200: 0.9, 1000: 0.9, 800: 0.9 };
    expect(follow(1, [usual, large])).toEqual([800, 1200, 1000]);
  });
});
