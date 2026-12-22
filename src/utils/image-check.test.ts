import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { convertPngToJpeg } from "../processors/image-converter.js";
import { optimizeImages } from "../processors/image-processor.js";
import { convertToWebp } from "../processors/webp-converter.js";
import { collectDiagnostics } from "./diagnostics.js";
import { findImageDamage } from "./image-check.js";

const width = 900,
  height = 700;
const pixels = Buffer.alloc(width * height * 3);
// Deterministic noise: large enough for every step, which all skip light images.
for (let index = 0, seed = 1; index < pixels.length; index++) {
  seed = (seed * 48271) % 2147483647;
  pixels[index] = seed & 255;
}
const image = () => sharp(pixels, { raw: { width, height, channels: 3 } });
// AVIF encoding is slow: the format checks only need a few hundred pixels per side.
const small = () => image().resize(200, 150);
const incomplete = "its data is incomplete or corrupt";
const cut = (bytes: Buffer, share: number) => bytes.subarray(0, Math.floor(bytes.length * share));

describe("damaged image check", () => {
  let root: string;
  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "image-check-"));
    for (const method of ["log", "warn", "error"] as const)
      vi.spyOn(console, method).mockImplementation(() => {});
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.rm(root, { recursive: true, force: true });
  });
  const damage = async (name: string, bytes: Buffer) => {
    const file = path.join(root, name);
    await fs.writeFile(file, bytes);
    return findImageDamage(file);
  };

  it.each(["png", "jpeg", "webp", "gif", "avif"] as const)(
    "accepts a complete %s and refuses a cut one",
    async (format) => {
      const bytes = await small().toFormat(format).toBuffer();
      expect(await damage(`whole.${format}`, bytes)).toBeUndefined();
      expect(await damage(`cut.${format}`, cut(bytes, 0.95))).toBe(incomplete);
      expect(await damage(`half.${format}`, cut(bytes, 0.5))).toBe(incomplete);
    }
  );

  it("refuses a file that is not an image", async () => {
    expect(await damage("page.png", Buffer.from("<html></html>"))).toBe(
      "it is not a readable image file"
    );
  });

  it("never blames a healthy image checked at the same time as damaged ones", async () => {
    const bytes = await small().png().toBuffer();
    const results = await Promise.all(
      Array.from({ length: 24 }, (_, index) =>
        damage(`${index}.png`, index % 2 ? bytes : cut(bytes, 0.5))
      )
    );
    expect(results).toEqual(results.map((_, index) => (index % 2 ? undefined : incomplete)));
  });

  it("names the damaged image and keeps its bytes in every image step", async () => {
    const bytes = cut(await image().png().toBuffer(), 0.5);
    const file = path.join(root, "OPS/images/plan.png");
    await fs.mkdir(path.join(root, "META-INF"));
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, bytes);
    await fs.writeFile(
      path.join(root, "META-INF/container.xml"),
      '<container><rootfiles><rootfile full-path="OPS/content.opf"/></rootfiles></container>'
    );
    await fs.writeFile(
      path.join(root, "OPS/content.opf"),
      '<package version="3.0"><manifest><item id="i" href="images/plan.png" media-type="image/png"/></manifest><spine/></package>'
    );
    for (const step of [
      () => optimizeImages(root),
      () => convertPngToJpeg(root, 85),
      () => convertToWebp(root),
    ]) {
      const messages: string[] = [];
      await collectDiagnostics<unknown>(step, ({ message }) => void messages.push(message));
      expect(messages).toHaveLength(1);
      expect(messages[0]).toMatch(
        /Damaged or incomplete image \S*images\/plan\.png \(its data is incomplete/
      );
      expect(messages[0]).not.toContain(root);
      expect(await fs.readFile(file)).toEqual(bytes);
    }
    expect(await fs.readdir(path.dirname(file))).toEqual(["plan.png"]);
  });
});
