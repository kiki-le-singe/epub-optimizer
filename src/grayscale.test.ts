import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import os from "node:os";
import path from "node:path";
import fs from "fs-extra";
import sharp, { type Sharp } from "sharp";
import { createAnimatedWebp } from "../scripts/image-fixtures.js";
import { convertPngToJpeg } from "./processors/image-converter.js";
import { compressImage } from "./processors/image-processor.js";
import { convertToWebp } from "./processors/webp-converter.js";
import type { ImageQualityRecord } from "./utils/image-quality-record.js";
import { imageSsim } from "./utils/image-quality.js";

const WIDTH = 480;
const HEIGHT = 360;

/** Smooth colored shapes, with an optional transparent left third. */
function picture(alpha = false): Sharp {
  const channels = alpha ? 4 : 3;
  const pixels = Buffer.alloc(WIDTH * HEIGHT * channels);
  for (let y = 0; y < HEIGHT; y++)
    for (let x = 0; x < WIDTH; x++) {
      const offset = (y * WIDTH + x) * channels;
      const ring = Math.sin(Math.hypot(x - 200, y - 160) / 11) * 55;
      const grain = ((x * 7919 + y * 104729) % 13) - 6;
      pixels[offset] = Math.max(0, Math.min(255, 60 + (x / WIDTH) * 150 + ring + grain));
      pixels[offset + 1] = Math.max(0, Math.min(255, 40 + (y / HEIGHT) * 170 - ring + grain));
      pixels[offset + 2] = Math.max(0, Math.min(255, 130 + ring / 2 + grain));
      if (alpha) pixels[offset + 3] = x < WIDTH / 3 ? 0 : 255;
    }
  return sharp(pixels, { raw: { width: WIDTH, height: HEIGHT, channels } });
}

/** Largest difference between the red, green and blue values of a visible pixel, on every frame. */
async function color(file: string | Buffer): Promise<number> {
  const { data, info } = await sharp(file, { animated: true })
    .flatten({ background: "#ffffff" })
    .toColourspace("srgb")
    .raw()
    .toBuffer({ resolveWithObject: true });
  let largest = 0;
  if (info.channels === 3)
    for (let index = 0; index < data.length; index += 3) {
      const [red, green, blue] = [data[index]!, data[index + 1]!, data[index + 2]!];
      largest = Math.max(largest, Math.max(red, green, blue) - Math.min(red, green, blue));
    }
  return largest;
}

let root: string;
let records: ImageQualityRecord[];
const onQuality = (record: ImageQualityRecord) => records.push(record);
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "epub-grayscale-"));
  records = [];
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.remove(root);
});

describe("black-and-white images", () => {
  it.each([
    ["photo.jpg", () => picture().jpeg({ quality: 95 })],
    ["print.jpg", () => picture().toColourspace("cmyk").jpeg({ quality: 95 })],
    ["drawing.png", () => picture().png()],
    ["photo.webp", () => picture().webp({ quality: 95 })],
    ["photo.avif", () => picture().avif({ quality: 90, effort: 0 })],
  ])("re-encodes %s without its colors, lighter than in color", async (name, encode) => {
    const source = await encode().toBuffer();
    const [colored, gray] = [path.join(root, "color", name), path.join(root, "gray", name)];
    await fs.outputFile(colored, source);
    await fs.outputFile(gray, source);
    expect(await color(source)).toBeGreaterThan(60);

    await compressImage(colored, { onQuality });
    await compressImage(gray, { onQuality, grayscale: true });

    expect(await color(colored)).toBeGreaterThan(60);
    // Lossy formats that always store colors may keep a rounding difference.
    expect(await color(gray)).toBeLessThanOrEqual(3);
    expect((await fs.stat(gray)).size).toBeLessThan((await fs.stat(colored)).size);
    const { width, height, format } = await sharp(gray).metadata();
    expect([width, height, format]).toEqual([
      WIDTH,
      HEIGHT,
      (await sharp(source).metadata()).format,
    ]);
    expect(records.map((record) => record.grayscale)).toEqual([undefined, true]);
    expect(records[1]!.outcome).toBe("accepted");
    // The loss of colors is asked for: only the other differences count.
    expect(records[1]!.ssim).toBeGreaterThan(0.85);
  });

  it("keeps transparency", async () => {
    const file = path.join(root, "logo.png");
    await picture(true).png().toFile(file);
    await compressImage(file, { grayscale: true, onQuality });
    expect(records).toMatchObject([{ outcome: "accepted", grayscale: true }]);
    expect(await color(file)).toBe(0);
    const alpha = await sharp(file).ensureAlpha().extractChannel(3).raw().toBuffer();
    expect([alpha[10], alpha[WIDTH - 10]]).toEqual([0, 255]);
  });

  it("keeps every frame of an animation", async () => {
    const webp = path.join(root, "moving.webp");
    await fs.writeFile(webp, await createAnimatedWebp(100));
    const gif = path.join(root, "moving.gif");
    await sharp(await createAnimatedWebp(100), { animated: true })
      .gif()
      .toFile(gif);
    for (const file of [webp, gif]) {
      const before = await sharp(file, { animated: true }).metadata();
      expect(await color(file)).toBeGreaterThan(20);
      await compressImage(file, { grayscale: true, minSsim: 0 });
      const after = await sharp(file, { animated: true }).metadata();
      expect([after.pages, after.pageHeight, after.delay]).toEqual([
        before.pages,
        before.pageHeight,
        before.delay,
      ]);
      expect(await color(file), file).toBeLessThanOrEqual(3);
    }
  });

  it("keeps an image in color when black and white would not be lighter", async () => {
    const file = path.join(root, "small.jpg");
    const pixels = Buffer.alloc(700 * 700 * 3);
    let seed = 7;
    for (let index = 0; index < pixels.length; index++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      pixels[index] = seed >>> 24;
    }
    await sharp(pixels, { raw: { width: 700, height: 700, channels: 3 } })
      .jpeg({ quality: 5 })
      .toFile(file);
    const before = await fs.readFile(file);
    await compressImage(file, { grayscale: true, jpegQuality: 90, onQuality });
    expect((await fs.readFile(file)).equals(before)).toBe(true);
    expect(records).toEqual([]);
  });

  it("still notices an encode that damages the image", async () => {
    const reference = () => picture();
    const faithful = await picture().grayscale().jpeg({ quality: 90 }).toBuffer();
    const damaged = await picture().grayscale().blur(12).jpeg({ quality: 90 }).toBuffer();
    expect(await imageSsim(reference, faithful, true)).toBeGreaterThan(0.95);
    expect(await imageSsim(reference, faithful)).toBeLessThan(0.85);
    expect(await imageSsim(reference, damaged, true)).toBeLessThan(0.85);

    const file = path.join(root, "photo.jpg");
    await picture().jpeg({ quality: 100 }).toFile(file);
    await compressImage(file, { grayscale: true, jpegQuality: 1, minSsim: 0.9, onQuality });
    expect(records).toMatchObject([{ outcome: "fallback", grayscale: true }]);
    expect(await color(file)).toBe(0);
  });

  it("applies to images converted to JPEG or WebP", async () => {
    const book = async (name: string) => {
      const dir = path.join(root, name);
      await fs.outputFile(
        path.join(dir, "META-INF/container.xml"),
        '<container><rootfiles><rootfile full-path="OPS/content.opf"/></rootfiles></container>'
      );
      await fs.outputFile(
        path.join(dir, "OPS/content.opf"),
        '<package version="3.0"><manifest><item id="p" href="page.png" media-type="image/png"/></manifest></package>'
      );
      await fs.outputFile(path.join(dir, "OPS/c.xhtml"), '<html><img src="page.png"/></html>');
      await picture().png({ compressionLevel: 0 }).toFile(path.join(dir, "OPS/page.png"));
      return dir;
    };
    const [jpeg, webp] = await Promise.all([book("jpeg"), book("webp")]);
    await convertPngToJpeg(jpeg, 80, 1, undefined, undefined, { grayscale: true, onQuality });
    await convertToWebp(webp, { grayscale: true, onQuality });
    expect(records).toMatchObject([
      { operation: "png-to-jpeg", outcome: "accepted", grayscale: true },
      { operation: "to-webp", outcome: "accepted", grayscale: true },
    ]);
    expect((await sharp(path.join(jpeg, "OPS/page.jpg")).metadata()).channels).toBe(1);
    expect(await color(path.join(webp, "OPS/page.webp"))).toBeLessThanOrEqual(3);

    // Rejected conversions say how they were compared too.
    records = [];
    const strict = { grayscale: true, minSsim: 1, onQuality };
    const [keptJpeg, keptWebp] = await Promise.all([book("jpeg2"), book("webp2")]);
    await convertPngToJpeg(keptJpeg, 1, 1, undefined, undefined, strict);
    await convertToWebp(keptWebp, { ...strict, quality: 1 });
    expect(records[0]).toMatchObject({
      operation: "png-to-jpeg",
      outcome: "kept-original",
      grayscale: true,
    });
    // The lossless fallback of WebP is exact, even in black and white.
    expect(records[1]).toMatchObject({ operation: "to-webp", outcome: "fallback", ssim: 1 });
  });
});
