import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { deflateSync, inflateSync } from "node:zlib";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAnimatedPng, pngChunk } from "../../scripts/image-fixtures.js";
import { collectDiagnostics } from "../utils/diagnostics.js";
import { recompressPng, recompressPngFiles } from "./png-recompressor.js";

const width = 203;
const height = 151;

/** Smooth RGBA pixels with light grain; fully transparent ones keep a hidden color. */
function rgba(): Buffer {
  const pixels = Buffer.alloc(width * height * 4);
  for (let y = 0, seed = 1; y < height; y++)
    for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * 4;
      seed = (seed * 48271) % 2147483647;
      pixels[offset] = (x + (seed & 3)) & 255;
      pixels[offset + 1] = (y + (seed & 7)) & 255;
      pixels[offset + 2] = (x + y) & 255;
      pixels[offset + 3] = x < 40 ? 0 : 255;
    }
  return pixels;
}
const image = () => sharp(rgba(), { raw: { width, height, channels: 4 } });
const weak = { compressionLevel: 1, adaptiveFiltering: true };

interface Chunk {
  type: string;
  data: Buffer;
}
function chunks(file: Buffer): Chunk[] {
  const list: Chunk[] = [];
  for (let offset = 8; offset < file.length;) {
    const length = file.readUInt32BE(offset);
    const data = file.subarray(offset + 8, offset + 8 + length);
    const type = file.toString("latin1", offset + 4, offset + 8);
    // Rebuilding the chunk also checks its checksum.
    expect(pngChunk(type, data)).toEqual(file.subarray(offset, offset + length + 12));
    list.push({ type, data });
    offset += length + 12;
  }
  return list;
}
const stream = (list: Chunk[]) =>
  inflateSync(Buffer.concat(list.filter(({ type }) => type === "IDAT").map(({ data }) => data)));
const others = (list: Chunk[]) => list.filter(({ type }) => type !== "IDAT");
/** Inserts chunks right after IHDR. */
const insert = (file: Buffer, ...added: Buffer[]) =>
  Buffer.concat([file.subarray(0, 33), ...added, file.subarray(33)]);

describe("lossless PNG recompression", () => {
  let root: string;
  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "png-recompressor-"));
    for (const method of ["log", "error"] as const)
      vi.spyOn(console, method).mockImplementation(() => {});
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.rm(root, { recursive: true, force: true });
  });

  it.each([
    ["transparent", () => image().png(weak), { ct: 6, depth: 8 }],
    ["opaque", () => image().removeAlpha().png(weak), { ct: 2, depth: 8 }],
    ["interlaced", () => image().png({ ...weak, progressive: true }), { ct: 6, depth: 8 }],
    ["palette", () => image().png({ ...weak, palette: true }), { ct: 3, depth: 8 }],
    ["16-bit", () => image().removeAlpha().toColourspace("rgb16").png(weak), { ct: 2, depth: 16 }],
    [
      "4-color palette",
      () =>
        image()
          .removeAlpha()
          .png({ ...weak, palette: true, colours: 4 }),
      { ct: 3, depth: 2 },
    ],
  ] as const)("keeps every pixel byte and chunk of a %s PNG", async (_name, encode, format) => {
    const source = insert(
      await encode().withIccProfile("p3").withMetadata({ density: 300 }).toBuffer(),
      pngChunk("tEXt", Buffer.from("Comment\0kept"))
    );
    const before = chunks(source);
    expect(before[0]!.data[9]).toBe(format.ct);
    expect(before[0]!.data[8]).toBe(format.depth);
    expect(before.map(({ type }) => type)).toEqual(expect.arrayContaining(["iCCP", "pHYs"]));

    const result = await recompressPng(source);
    if (!("bytes" in result)) throw new Error(result.kept);
    const after = chunks(result.bytes);
    expect(result.bytes.length).toBeLessThan(source.length);
    expect(others(after)).toEqual(others(before));
    expect(stream(after)).toEqual(stream(before));
    const decoded = (file: Buffer) => sharp(file).raw().toBuffer();
    expect((await decoded(result.bytes)).equals(await decoded(source))).toBe(true);
    // A second run has nothing left to gain.
    expect(await recompressPng(result.bytes)).toEqual({ kept: "already well compressed" });
  });

  it("drops only Apple's index of the old compressed data", async () => {
    const plain = await image().png(weak).toBuffer();
    const result = await recompressPng(insert(plain, pngChunk("iDOT", Buffer.alloc(28))));
    expect(result).toEqual(await recompressPng(plain));
  });

  it("keeps files it cannot safely rewrite", async () => {
    const plain = await image().png(weak).toBuffer();
    const idat = chunks(plain).find(({ type }) => type === "IDAT")!.data;
    const start = plain.indexOf("IDAT") - 4;
    const end = start + idat.length + 12;
    const unusual = { kept: "unusual PNG structure" };
    // A signature of the whole file, an unknown critical chunk, split data, extra pixels.
    expect(await recompressPng(insert(plain, pngChunk("caBX", Buffer.alloc(9))))).toEqual(unusual);
    expect(await recompressPng(insert(plain, pngChunk("CgBI", Buffer.alloc(4))))).toEqual(unusual);
    const split = [pngChunk("IDAT", idat), pngChunk("tEXt", Buffer.from("a\0b"))];
    expect(
      await recompressPng(
        Buffer.concat([plain.subarray(0, start), ...split, pngChunk("IDAT", idat)])
      )
    ).toEqual(unusual);
    const longer = pngChunk("IDAT", deflateSync(Buffer.alloc((width * 4 + 1) * height + 5)));
    expect(
      await recompressPng(Buffer.concat([plain.subarray(0, start), longer, plain.subarray(end)]))
    ).toEqual(unusual);
    expect(await recompressPng(createAnimatedPng())).toEqual({ kept: "animated PNG" });
    expect(await recompressPng(await image().jpeg().toBuffer())).toEqual({
      kept: "not a PNG file",
    });
    const huge = Buffer.from(plain);
    huge.writeUInt32BE(100_000, 16);
    huge.writeUInt32BE(100_000, 20);
    expect(await recompressPng(huge)).toEqual({ kept: "image too large" });
  });

  it("rewrites a book's PNGs in place, except skipped, foreign and damaged files", async () => {
    const plain = await image().png(weak).toBuffer();
    const corrupt = Buffer.from(plain);
    corrupt[Math.floor(plain.length / 2)]! ^= 255;
    const files: Record<string, Buffer> = {
      "a.PNG": plain,
      "cover.png": plain,
      "cut.png": plain.subarray(0, plain.length / 2),
      "corrupt.png": corrupt,
      "photo.jpg": await image().jpeg().toBuffer(),
    };
    for (const [name, bytes] of Object.entries(files))
      await fs.writeFile(path.join(root, name), bytes);
    const messages: string[] = [];
    await collectDiagnostics(
      () => recompressPngFiles(root, { skip: new Set([path.join(root, "cover.png")]) }),
      ({ message }) => void messages.push(message)
    );
    expect(messages.sort()).toEqual([
      expect.stringMatching(/^Damaged or incomplete image corrupt\.png /),
      expect.stringMatching(/^Damaged or incomplete image cut\.png /),
    ]);
    expect((await fs.readdir(root)).sort()).toEqual(Object.keys(files).sort());
    for (const [name, bytes] of Object.entries(files)) {
      const written = await fs.readFile(path.join(root, name));
      if (name === "a.PNG") expect(written.length).toBeLessThan(plain.length);
      else expect(written.equals(bytes)).toBe(true);
    }
  });
});
