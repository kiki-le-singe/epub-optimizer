import { afterEach, beforeEach, expect, it, vi } from "vitest";
import os from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import fs from "fs-extra";
import sharp from "sharp";
import unzipper from "unzipper";
import { compressEPUB } from "./processors/archive-processor.js";
import { runOptimization } from "./optimization.js";
import { runAsync as validateEPUB } from "./scripts/validate-epub.js";
import type { Args } from "./types.js";
import type { PipelineReport } from "./utils/run-report.js";
import { applyPipelineOptions } from "./utils/pipeline-options.js";

vi.mock("./scripts/validate-epub.js", () => ({ runAsync: vi.fn().mockResolvedValue(undefined) }));
vi.mock("./utils/validator-setup.js", () => ({
  assertValidatorReady: vi.fn().mockResolvedValue(undefined),
}));

let root: string;
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "target-size-"));
  for (const method of ["log", "warn", "error"] as const)
    vi.spyOn(console, method).mockImplementation(() => {});
  vi.mocked(validateEPUB).mockClear();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.remove(root);
});

/** One page with a detailed photograph-like image. */
async function makeBook({
  side = 2000,
  fixedLayout = false,
  version = "3.0",
} = {}): Promise<string> {
  const book = path.join(root, "book");
  const page = (body: string) =>
    `<?xml version="1.0" encoding="UTF-8"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>T</title></head><body>${body}</body></html>`;
  const files: Record<string, string> = {
    mimetype: "application/epub+zip",
    "META-INF/container.xml":
      '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OPS/package.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
    "OPS/package.opf": `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="${version}" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:test:target</dc:identifier><dc:title>T</dc:title><dc:language>en</dc:language>${fixedLayout ? '<meta property="rendition:layout">pre-paginated</meta>' : ""}</metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="page" href="page.xhtml" media-type="application/xhtml+xml"/><item id="photo" href="photo.jpg" media-type="image/jpeg"/></manifest><spine><itemref idref="page"/></spine></package>`,
    "OPS/nav.xhtml": page(
      '<nav epub:type="toc"><ol><li><a href="page.xhtml">Page</a></li></ol></nav>'
    ),
    "OPS/page.xhtml": page('<p>Text</p><img src="photo.jpg" alt="Photo"/>'),
  };
  for (const [name, content] of Object.entries(files))
    await fs.outputFile(path.join(book, name), content);
  // Pseudo-random grain, identical on every run.
  let seed = 1;
  const pixels = Buffer.from(
    Array.from({ length: 160 * 80 * 3 }, () => {
      seed = (seed * 48271) % 2147483647;
      return 64 + (seed % 128);
    })
  );
  const grain = await sharp(pixels, { raw: { width: 160, height: 80, channels: 3 } })
    .png()
    .toBuffer();
  await sharp(grain)
    .resize(side, side / 2)
    .jpeg({ quality: 95 })
    .toFile(path.join(book, "OPS/photo.jpg"));
  const input = path.join(root, "input.epub");
  await compressEPUB(input, book);
  return input;
}

async function optimize(
  input: string,
  extra: Partial<Args> = {},
  afterExtract?: (directory: string) => Promise<void>
) {
  const output = path.join(root, "output.epub");
  let report: PipelineReport | undefined;
  const args = applyPipelineOptions({
    input,
    output,
    temp: path.join(root, "work"),
    clean: true,
    jpgQuality: 70,
    pngQuality: 0.6,
    fonts: false,
    strict: true,
    profile: false,
    preset: "balanced",
    doctor: false,
    inspect: false,
    lang: "en",
    _: [],
    $0: "test",
    ...extra,
  } as Args);
  await runOptimization(args, { afterExtract, onReport: (value) => (report = value) });
  const photo = (await unzipper.Open.file(output)).files.find(({ path }) =>
    path.endsWith("photo.jpg")
  );
  const { width } = photo ? await sharp(await photo.buffer()).metadata() : {};
  return { report: report!, bytes: (await fs.stat(output)).size, width };
}
/** Megabytes that `bytes` just fits. */
const limit = (bytes: number) => ({ targetSize: bytes / 1_000_000 });

it("keeps the usual result when it already fits", async () => {
  const input = await makeBook();
  const usual = await optimize(input);
  const fitted = await optimize(input, limit(usual.bytes));
  expect(fitted).toMatchObject({ bytes: usual.bytes, width: 1600 });
  expect(fitted.report.targetSize).toEqual({
    bytes: usual.bytes,
    reached: true,
    maxImageDim: 1600,
    attempts: [{ maxImageDim: 1600, outputBytes: usual.bytes }],
  });
  expect(usual.report).not.toHaveProperty("targetSize");
});

it("reduces images from the source book until it fits, and validates only that version", async () => {
  const input = await makeBook();
  const expected = await optimize(input, { maxImageDim: 1000 });
  vi.mocked(validateEPUB).mockClear();
  const { report, bytes, width } = await optimize(input, limit(expected.bytes));
  // The same bytes as a direct run: images were not compressed several times.
  expect({ bytes, width }).toEqual({ bytes: expected.bytes, width: 1000 });
  expect(report.targetSize).toMatchObject({ reached: true, maxImageDim: 1000 });
  // The estimate skips 1200 pixels, which is then tried because 1000 pixels fits.
  expect(report.targetSize!.attempts.map((attempt) => attempt.maxImageDim)).toEqual([
    1600, 1000, 1200,
  ]);
  expect(validateEPUB).toHaveBeenCalledOnce();
  // The report describes one version, without duplicated steps or images.
  expect(report.steps.map(({ name }) => name)).toEqual(expected.report.steps.map((s) => s.name));
  expect(report.imageQuality!.images).toHaveLength(1);
  expect(report.sizes!.outputBytes).toBe(bytes);
  // The local interface reads these headers to tell the user about the new tries.
  const stages = vi.mocked(console.log).mock.calls.map(([line]) => String(line).trim());
  expect(stages.filter((line) => /Images (Further )?===$/.test(line))).toEqual([
    "=== Reduce Images Further ===",
    "=== Try Larger Images ===",
  ]);
  expect(stages.at(-1)).toContain("Optimized book");
});

it("starts from the original dimensions when asked to", async () => {
  const input = await makeBook();
  const original = await optimize(input, { maxImageDim: 0 });
  const fitted = await optimize(input, { maxImageDim: 0, ...limit(original.bytes - 1) });
  expect(original.width).toBe(2000);
  expect(fitted.width).toBe(1600);
  expect(fitted.report.targetSize!.attempts.map((attempt) => attempt.maxImageDim)).toEqual([
    0, 1600,
  ]);
});

it("says when the kept temporary files are not those of the published version", async () => {
  const input = await makeBook();
  const logged = () => vi.mocked(console.log).mock.calls.flat().join("\n");
  const note = "They belong to the last version tried, not to the published one.";
  const { bytes } = await optimize(input, { clean: false, maxImageDim: 1000 });
  expect(logged()).toContain("Temporary files were kept in");
  expect(logged()).not.toContain(note);
  await fs.remove(path.join(root, "work"));
  const { width } = await optimize(input, { clean: false, ...limit(bytes) });
  expect(width).toBe(1000);
  expect(logged()).toContain(note);
});

it("goes straight to the lightest version when the target is out of reach", async () => {
  const input = await makeBook();
  const { report, width } = await optimize(input, { targetSize: 0.000001 });
  expect(report.success).toBe(true);
  expect(report.targetSize).toMatchObject({ bytes: 1, reached: false, maxImageDim: 800 });
  expect(report.targetSize!.attempts.map((attempt) => attempt.maxImageDim)).toEqual([1600, 800]);
  expect(width).toBe(800);
  // No candidate or temporary directory is left behind.
  expect((await fs.readdir(root)).sort()).toEqual(["book", "input.epub", "output.epub"]);
});

it.each([
  ["a fixed-layout book", { fixedLayout: true }, 2000],
  ["images that are already small", { side: 700 }, 700],
])("does not try again for %s", async (_name, book, width) => {
  const input = await makeBook(book);
  const result = await optimize(input, { targetSize: 0.001, strict: false });
  expect(result.width).toBe(width);
  expect(result.report.targetSize).toMatchObject({ reached: false });
  expect(result.report.targetSize!.attempts).toHaveLength(1);
});

it("suggests WebP when it was not used and images weigh enough", async () => {
  const input = await makeBook({ side: 700 });
  const missed = { targetSize: 0.001, strict: false };
  const suggested = await optimize(input, missed);
  expect(suggested.report.targetSize).toMatchObject({ reached: false, webpSuggested: true });
  // The suggestion holds: the same book is lighter with WebP images.
  const converted = await optimize(input, { ...missed, convertWebp: true });
  expect(converted.bytes).toBeLessThan(suggested.bytes);
  expect(converted.report.targetSize).not.toHaveProperty("webpSuggested");
  expect((await optimize(input, { targetSize: 25 })).report.targetSize).not.toHaveProperty(
    "webpSuggested"
  );
  // Here, images are a small part of the book.
  const heavy = await optimize(input, missed, (dir) =>
    fs.writeFile(path.join(dir, "OPS/extra.bin"), randomBytes(2_000_000))
  );
  expect(heavy.report.targetSize).not.toHaveProperty("webpSuggested");
});

it("does not suggest WebP for EPUB 2, which cannot use it", async () => {
  const input = await makeBook({ side: 700, version: "2.0" });
  const { report } = await optimize(input, { targetSize: 0.001, strict: false });
  expect(report.targetSize).toMatchObject({ reached: false });
  expect(report.targetSize).not.toHaveProperty("webpSuggested");
});

it("keeps an earlier version when the next one is heavier", async () => {
  const input = await makeBook();
  let tries = 0;
  const { report, bytes, width } = await optimize(input, { targetSize: 0.001 }, async (dir) => {
    if (++tries > 1) await fs.writeFile(path.join(dir, "OPS/extra.bin"), randomBytes(2_000_000));
  });
  const [first, ...others] = report.targetSize!.attempts;
  expect(others.every(({ outputBytes }) => outputBytes > first!.outputBytes)).toBe(true);
  expect({ bytes, width }).toEqual({ bytes: first!.outputBytes, width: 1600 });
  expect(report.targetSize).toMatchObject({ reached: false, maxImageDim: 1600 });
});

it("leaves an existing output untouched when a later try fails", async () => {
  const input = await makeBook();
  const output = path.join(root, "output.epub");
  await fs.writeFile(output, "previous");
  let tries = 0;
  await expect(
    optimize(input, { targetSize: 0.001 }, async () => {
      if (++tries > 1) throw new Error("disk full");
    })
  ).rejects.toThrow("disk full");
  expect(await fs.readFile(output, "utf8")).toBe("previous");
  expect((await fs.readdir(root)).filter((name) => name.includes("candidate"))).toEqual([]);
});
