import { afterEach, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { buffer } from "node:stream/consumers";
import yazl from "yazl";
import { imageMediaType, listImagePairs, readArchiveImage } from "./images.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true });
});

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 9]);
const WEBP = Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBPVP8 ")]);

/** Writes a zip with the given entries, in order; a repeated name is written twice. */
async function writeZip(file: string, entries: Array<[string, Buffer]>): Promise<void> {
  const zip = new yazl.ZipFile();
  for (const [name, content] of entries) zip.addBuffer(content, name);
  zip.end();
  await fs.writeFile(file, await buffer(zip.outputStream as NodeJS.ReadableStream));
}

async function books(input: Array<[string, Buffer]>, output: Array<[string, Buffer]>) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "epub-ui-images-test-"));
  roots.push(dir);
  const files = { input: path.join(dir, "input.epub"), output: path.join(dir, "optimized.epub") };
  await writeZip(files.input, input);
  await writeZip(files.output, output);
  return files;
}

it("recognizes raster images by their bytes and refuses SVG or anything else", () => {
  expect(imageMediaType(JPEG)).toBe("image/jpeg");
  expect(imageMediaType(PNG)).toBe("image/png");
  expect(imageMediaType(Buffer.from("GIF89a..."))).toBe("image/gif");
  expect(imageMediaType(WEBP)).toBe("image/webp");
  expect(imageMediaType(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeUndefined();
  expect(imageMediaType(Buffer.from("<html><script>"))).toBeUndefined();
  expect(imageMediaType(Buffer.alloc(0))).toBeUndefined();
});

it("pairs each original image with its final file, least faithful first", async () => {
  const { input, output } = await books(
    [
      ["OPS/a.png", PNG],
      ["OPS/b.jpg", Buffer.concat([JPEG, Buffer.alloc(90)])],
      ["OPS/c.jpg", JPEG],
      ["OPS/kept.jpg", JPEG],
      ["OPS/gone.jpg", JPEG],
    ],
    [
      ["OPS/a.webp", WEBP],
      ["OPS/b.jpg", JPEG],
      ["OPS/c.jpg", JPEG],
      ["OPS/kept.jpg", JPEG],
    ]
  );
  const records = [
    // PNG to JPEG, then the JPEG becomes WebP: one pair, scored by its lowest step.
    {
      path: "OPS/a.png",
      operation: "png-to-jpeg",
      convertedTo: "OPS/a.jpg",
      ssim: 0.97,
      outcome: "accepted",
    },
    {
      path: "OPS/a.jpg",
      operation: "to-webp",
      convertedTo: "OPS/a.webp",
      ssim: 0.95,
      outcome: "fallback",
    },
    { path: "OPS/b.jpg", operation: "recompress", ssim: 0.91, outcome: "accepted" },
    { path: "OPS/c.jpg", operation: "recompress", ssim: 0.99, outcome: "accepted" },
    { path: "OPS/kept.jpg", operation: "recompress", ssim: 0.8, outcome: "kept-original" },
    // Missing from the output, outside the book, malformed or unknown: left out.
    { path: "OPS/gone.jpg", operation: "recompress", ssim: 0.5, outcome: "accepted" },
    { path: "../etc/x.jpg", operation: "recompress", ssim: 0.5, outcome: "accepted" },
    { path: "OPS/c.jpg", operation: "resize", ssim: 0.1, outcome: "accepted" },
    { path: "OPS/c.jpg", operation: "recompress", ssim: 2, outcome: "accepted" },
    null,
  ];
  expect(await listImagePairs(records, input, output)).toEqual([
    {
      before: "OPS/b.jpg",
      after: "OPS/b.jpg",
      ssim: 0.91,
      operations: ["recompress"],
      fallback: false,
      beforeBytes: 97,
      afterBytes: 7,
    },
    {
      before: "OPS/a.png",
      after: "OPS/a.webp",
      ssim: 0.95,
      operations: ["png-to-jpeg", "to-webp"],
      fallback: true,
      beforeBytes: 10,
      afterBytes: WEBP.length,
    },
    {
      before: "OPS/c.jpg",
      after: "OPS/c.jpg",
      ssim: 0.99,
      operations: ["recompress"],
      fallback: false,
      beforeBytes: 7,
      afterBytes: 7,
    },
  ]);
  expect((await listImagePairs(records, input, output, 1)).map((pair) => pair.before)).toEqual([
    "OPS/b.jpg",
  ]);
  expect(await listImagePairs(undefined, input, output)).toEqual([]);
});

it("leaves out SVG and ambiguous entries", async () => {
  const svg = Buffer.from("<svg/>");
  const { input, output } = await books(
    [
      ["img/v.svg", svg],
      ["img/twice.jpg", JPEG],
      ["img/twice.jpg", JPEG],
    ],
    [
      ["img/v.svg", svg],
      ["img/twice.jpg", JPEG],
    ]
  );
  const records = ["img/v.svg", "img/twice.jpg"].map((entry) => ({
    path: entry,
    operation: "recompress",
    ssim: 0.9,
    outcome: "accepted",
  }));
  expect(await listImagePairs(records, input, output)).toEqual([]);
});

it("reads one raster entry and refuses disguised, missing, repeated or oversized ones", async () => {
  const { input } = await books(
    [
      ["a.jpg", JPEG],
      ["fake.png", Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')],
      ["twice.png", PNG],
      ["twice.png", PNG],
      ["huge.png", Buffer.concat([PNG, Buffer.alloc(16 * 1024 * 1024)])],
    ],
    []
  );
  expect(await readArchiveImage(input, "a.jpg")).toEqual({ type: "image/jpeg", bytes: JPEG });
  for (const name of ["fake.png", "missing.jpg", "twice.png", "huge.png"])
    expect(await readArchiveImage(input, name)).toBeUndefined();
});

it("refuses an archive replaced with a symlink", async () => {
  const { input, output } = await books([["a.jpg", JPEG]], []);
  await fs.rm(output);
  await fs.symlink(input, output);
  await expect(readArchiveImage(output, "a.jpg")).rejects.toThrow();
});
