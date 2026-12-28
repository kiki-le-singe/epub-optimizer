import { describe, expect, it } from "vitest";
import {
  measureWeight,
  printableName,
  weightCategory,
  weightShare,
  type ArchiveEntry,
} from "./epub-weight.js";

const entries = (sizes: Record<string, number>): Map<string, ArchiveEntry> =>
  new Map(
    Object.entries(sizes).map(([file, size]) => [file, { compressedBytes: size, bytes: size * 2 }])
  );

describe("EPUB weight", () => {
  it.each([
    ["cover.bin", "image/jpeg", "images"],
    ["drawing.svg", "image/svg+xml", "images"],
    ["a", "font/woff2", "fonts"],
    ["a", "application/vnd.ms-opentype", "fonts"],
    ["a", "application/x-font-ttf", "fonts"],
    ["a", "application/font-woff", "fonts"],
    ["a", "audio/mpeg", "media"],
    ["a", "video/mp4; codecs=avc1", "media"],
    ["chapter.xml", "application/xhtml+xml", "text"],
    ["a", " Text/CSS ", "styles"],
    ["a", "text/javascript", "scripts"],
    ["a", "application/x-javascript", "scripts"],
    ["toc.ncx", "application/x-dtbncx+xml", "other"],
    ["META-INF/container.xml", "", "other"],
    // A type that says nothing: the extension decides.
    ["Fonts/Body.OTF", "application/octet-stream", "fonts"],
    ["old/photo.JPG", "", "images"],
    ["intro.mp3", "", "media"],
    // The declared type wins over the extension.
    ["page.css", "application/xhtml+xml", "text"],
  ])("puts %s (%s) in %s", (file, type, category) => {
    expect(weightCategory(file, type)).toBe(category);
  });

  it("splits the whole archive between its files, heaviest first", () => {
    const weight = measureWeight(
      1000,
      entries({
        mimetype: 20,
        "a.xhtml": 100,
        "b.xhtml": 50,
        "photo.png": 300,
        "body.ttf": 400,
      }),
      new Map([["a.xhtml", "application/xhtml+xml"]])
    );
    expect(weight).toMatchObject({
      categories: [
        { category: "fonts", files: 1, compressedBytes: 400, bytes: 800 },
        { category: "images", files: 1, compressedBytes: 300, bytes: 600 },
        { category: "text", files: 2, compressedBytes: 150, bytes: 300 },
        { category: "other", files: 1, compressedBytes: 20, bytes: 40 },
      ],
      overheadBytes: 130,
    });
    expect(weight?.largest.map((file) => file.path)).toEqual([
      "body.ttf",
      "photo.png",
      "a.xhtml",
      "b.xhtml",
      "mimetype",
    ]);
    expect(weightShare(weight!, "fonts", 1000)).toBe(40);
    expect(weightShare(weight!, "media", 1000)).toBe(0);
  });

  it("lists ten files at most and refuses sizes that do not fit in the archive", () => {
    const many = entries(Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`${i}.png`, i])));
    expect(measureWeight(1000, many, new Map())?.largest).toHaveLength(10);
    expect(measureWeight(65, many, new Map())).toBeNull();
    expect(measureWeight(1000, new Map(), new Map())).toBeNull();
  });

  it("makes control, invisible and direction characters visible in a name", () => {
    expect(printableName("Été 東京.png")).toBe("Été 東京.png");
    expect(printableName("a\u001b[31mb\n\u202Egnp.exe\u200B")).toBe(
      "a\uFFFD[31mb\uFFFD\uFFFDgnp.exe\uFFFD"
    );
  });
});
