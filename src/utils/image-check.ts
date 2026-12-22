import { open } from "node:fs/promises";
import sharp from "sharp";

/** Raster types whose decoding can be checked. */
export const CHECKED_IMAGE_TYPES: ReadonlySet<string> = new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/gif",
  "image/webp",
  "image/avif",
]);

const INCOMPLETE = "its data is incomplete or corrupt";
const UNREADABLE = "it is not a readable image file";

/** libvips decodes a cut WebP file without an error, so compare the RIFF size with the file. */
async function isTruncatedWebp(file: string): Promise<boolean> {
  const handle = await open(file, "r");
  try {
    const header = Buffer.alloc(12);
    const { bytesRead } = await handle.read(header, 0, header.length, 0);
    return (
      bytesRead === header.length &&
      header.toString("latin1", 0, 4) === "RIFF" &&
      header.toString("latin1", 8, 12) === "WEBP" &&
      header.readUInt32LE(4) + 8 > (await handle.stat()).size
    );
  } finally {
    await handle.close();
  }
}

/**
 * Decodes a raster image completely and returns why that fails, or undefined when it works.
 * It applies the same tolerance as the optimizer, which refuses images with decoding warnings.
 */
export async function findImageDamage(file: string): Promise<string | undefined> {
  try {
    if (await isTruncatedWebp(file)) return INCOMPLETE;
    // Every line feeds the tiny result, so a cut or corrupt file cannot go unnoticed.
    await sharp(file, { animated: true })
      .resize(16, 16, { fit: "fill", fastShrinkOnLoad: false })
      .raw()
      .toBuffer();
    return undefined;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // A very large image is a limit of this check, not damage.
    if (/pixel limit/i.test(message)) return undefined;
    // libvips shares its error text between concurrent decodes, so its wording is not reliable.
    return /unsupported image format/i.test(message) ? UNREADABLE : INCOMPLETE;
  }
}

/** Explains a failed image step when the source image itself is the cause. */
export async function describeDamagedImage(
  file: string,
  label: string
): Promise<string | undefined> {
  const damage = await findImageDamage(file);
  return damage === undefined
    ? undefined
    : `Damaged or incomplete image ${label} (${damage}). It is kept as it is; replace it in the source book.`;
}
