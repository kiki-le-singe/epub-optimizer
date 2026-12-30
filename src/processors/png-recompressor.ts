import { randomUUID } from "node:crypto";
import path from "node:path";
import { promisify } from "node:util";
import zlib from "node:zlib";
import fs from "fs-extra";
import pLimit from "p-limit";
import { reportError, reportInfo } from "../utils/diagnostics.js";
import { describeDamagedImage } from "../utils/image-check.js";
import { collectFiles } from "../utils/files.js";
import { formatBytes, toContentRel } from "./image-converter.js";

const inflate = promisify(zlib.inflate);
const deflate = promisify(zlib.deflate);

const SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const CHANNELS: Readonly<Record<number, number>> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
/** Larger images are kept: their pixels would have to be held in memory. */
const MAX_PIXEL_BYTES = 256 * 1024 * 1024;
/** zlib runs in a pool of four threads, so more images would only use memory. */
const MAX_CONCURRENCY = 4;
/** Adam7 passes: first column, first row, column step, row step. */
const ADAM7 = [
  [0, 0, 8, 8],
  [4, 0, 8, 8],
  [0, 4, 4, 8],
  [2, 0, 4, 4],
  [0, 2, 2, 4],
  [1, 0, 2, 2],
  [0, 1, 1, 2],
] as const;
/**
 * Chunks marked "unsafe to copy" describe other parts of the file. These ones only depend
 * on the pixels, which never change here; any other one may be a signature or an index.
 */
const PIXEL_CHUNKS = new Set([
  ..."tRNS cHRM gAMA iCCP sBIT sRGB cICP mDCV cLLI bKGD hIST".split(" "),
]);

/** Bytes of filtered pixels announced by the header, or undefined when it is not valid. */
function filteredLength(header: Buffer): number | undefined {
  const width = header.readUInt32BE(0);
  const height = header.readUInt32BE(4);
  const channels = CHANNELS[header[9]!];
  if (!width || !height || !channels || header[10] !== 0 || header[11] !== 0) return undefined;
  const bits = channels * header[8]!;
  const size = (columns: number, rows: number) =>
    columns > 0 && rows > 0 ? rows * (1 + Math.ceil((columns * bits) / 8)) : 0;
  if (header[12] === 0) return size(width, height);
  if (header[12] !== 1) return undefined;
  return ADAM7.reduce(
    (sum, [x, y, dx, dy]) => sum + size(Math.ceil((width - x) / dx), Math.ceil((height - y) / dy)),
    0
  );
}

/**
 * Compresses the pixel stream of a PNG again and copies the other chunks, so pixels, hidden
 * colors, bit depth, palette, color profile and metadata cannot change.
 * @returns The smaller file, or the reason for keeping the original.
 * @throws When the compressed data is damaged.
 */
export async function recompressPng(file: Buffer): Promise<{ bytes: Buffer } | { kept: string }> {
  const unusual = { kept: "unusual PNG structure" };
  if (!file.subarray(0, 8).equals(SIGNATURE)) return { kept: "not a PNG file" };

  const head: Buffer[] = [file.subarray(0, 8)];
  const data: Buffer[] = [];
  let expected: number | undefined;
  let offset = 8;
  let end = 0;
  while (offset + 12 <= file.length) {
    const length = file.readUInt32BE(offset);
    const next = offset + length + 12;
    if (next > file.length) break;
    const type = file.toString("latin1", offset + 4, offset + 8);
    const content = file.subarray(offset + 8, next - 4);
    if (offset === 8) {
      if (type !== "IHDR" || length !== 13) return unusual;
      expected = filteredLength(content);
    }
    if (type === "acTL") return { kept: "animated PNG" };
    if (type === "IDAT") {
      if (end && end !== offset) return unusual;
      if (zlib.crc32(file.subarray(offset + 4, next - 4)) !== file.readUInt32BE(next - 4))
        throw new Error("PNG checksum mismatch");
      data.push(content);
      end = next;
    } else {
      // iDOT is Apple's index into the old compressed data: drop it, it would be wrong.
      const index = type === "iDOT" && !end;
      const known = /^(?:IHDR|PLTE|IEND)$/.test(type) || PIXEL_CHUNKS.has(type);
      const safe = /^[a-z]..[a-z]$/.test(type);
      if (!index && !known && !safe) return unusual;
      if (!end && !index) head.push(file.subarray(offset, next));
    }
    offset = next;
    if (type === "IEND") break;
  }
  if (!end) throw new Error("PNG without image data");
  if (expected === undefined) return unusual;
  if (expected > MAX_PIXEL_BYTES) return { kept: "image too large" };

  const original = Buffer.concat(data);
  // One more byte than announced is enough to notice a stream that is too long.
  const pixels = await inflate(original, { maxOutputLength: expected + 1 }).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ERR_BUFFER_TOO_LARGE") return undefined;
      throw error;
    }
  );
  if (pixels?.length !== expected) return unusual;
  const compressed = await deflate(pixels, { level: 9, memLevel: 9 });
  const chunk = Buffer.alloc(8);
  chunk.writeUInt32BE(compressed.length);
  chunk.write("IDAT", 4, "latin1");
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(zlib.crc32(compressed, zlib.crc32("IDAT")));
  const bytes = Buffer.concat([...head, chunk, compressed, checksum, file.subarray(end)]);
  if (bytes.length >= file.length) return { kept: "already well compressed" };
  if (!(await inflate(compressed, { maxOutputLength: expected })).equals(pixels))
    throw new Error("PNG recompression check failed");
  return { bytes };
}

/** Applies {@link recompressPng} to every PNG of an extracted book. */
export async function recompressPngFiles(
  dir: string,
  options: { concurrency?: number; skip?: ReadonlySet<string> } = {}
): Promise<void> {
  const files = (await collectFiles(dir, (file) => /\.png$/i.test(file))).filter(
    (file) => !options.skip?.has(file)
  );
  const limit = pLimit(Math.min(options.concurrency ?? MAX_CONCURRENCY, MAX_CONCURRENCY));
  let before = 0;
  let after = 0;
  await Promise.all(
    files.map((file) =>
      limit(async () => {
        const name = path.basename(file);
        const temporary = `${file}.${randomUUID()}.tmp`;
        try {
          const source = await fs.readFile(file);
          before += source.length;
          after += source.length;
          const result = await recompressPng(source);
          if ("kept" in result) {
            reportInfo(`Keeping ${name}: ${result.kept}`);
            return;
          }
          await fs.writeFile(temporary, result.bytes, { flag: "wx" });
          await fs.rename(temporary, file);
          after += result.bytes.length - source.length;
          reportInfo(
            `Recompressed ${name}: ${formatBytes(source.length)} → ${formatBytes(result.bytes.length)}, same pixels`
          );
        } catch (error) {
          await fs.remove(temporary);
          reportError(
            (await describeDamagedImage(file, toContentRel(dir, file))) ??
              `Error recompressing ${name}: ${error instanceof Error ? error.message : String(error)}`
          );
        }
      })
    )
  );
  if (files.length > 0)
    reportInfo(
      `PNG images without any pixel change: ${formatBytes(before)} → ${formatBytes(after)}`
    );
}
