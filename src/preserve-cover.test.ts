import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";
import fs from "fs-extra";
import sharp from "sharp";
import unzipper from "unzipper";
import { optimizeEPUB } from "./index.js";
import type { Args } from "./types.js";
import { compressEPUB } from "./processors/archive-processor.js";
import { runAsync as validateEPUB } from "./scripts/validate-epub.js";
import type { PipelineReport } from "./utils/run-report.js";
import {
  assertCoversPreserved,
  findDeclaredCovers,
  snapshotCoverBytes,
} from "./utils/epub-cover.js";

vi.mock("./scripts/validate-epub.js", () => ({ runAsync: vi.fn().mockResolvedValue(undefined) }));
vi.mock("./utils/validator-setup.js", () => ({
  assertValidatorReady: vi.fn().mockResolvedValue(undefined),
}));

const directories: string[] = [];
const sha = (data: Buffer) => crypto.createHash("sha256").update(data).digest("hex");

/** A large opaque PNG with detail, so resizing and JPEG conversion both apply. */
async function noisyPng(width: number, height: number): Promise<Buffer> {
  const pixels = Buffer.alloc(width * height * 3);
  for (let index = 0; index < pixels.length; index++) pixels[index] = (index * 7919) % 251;
  return sharp(pixels, { raw: { width, height, channels: 3 } })
    .png({ compressionLevel: 0 })
    .toBuffer();
}

const SVG_COVER =
  '<?xml version="1.0" encoding="UTF-8"?>\n<!-- cover artwork -->\n<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10">  <g>  <rect width="10" height="10" fill="#336699"/>  </g>  </svg>\n';

async function makeBook(
  root: string,
  options: { declaration: "epub3" | "epub2" | "both" | "none"; svg?: boolean }
) {
  const book = path.join(root, "book");
  const cover = options.svg ? "images/cover.svg" : "images/cover.png";
  const coverType = options.svg ? "image/svg+xml" : "image/png";
  const property = options.declaration === "epub3" || options.declaration === "both";
  const meta = options.declaration === "epub2" || options.declaration === "both";
  await fs.outputFile(path.join(book, "mimetype"), "application/epub+zip");
  await fs.outputFile(
    path.join(book, "META-INF/container.xml"),
    '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OPS/package.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'
  );
  await fs.outputFile(
    path.join(book, "OPS/package.opf"),
    `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">urn:test:cover</dc:identifier><dc:title>Cover</dc:title><dc:language>en</dc:language>${meta ? '<meta name="cover" content="cover-img"/>' : ""}</metadata><manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="page" href="page.xhtml" media-type="application/xhtml+xml"/>
    <item id="cover-img" href="${cover}" media-type="${coverType}"${property ? ' properties="cover-image"' : ""}/>
    <item id="other" href="images/other.png" media-type="image/png"/>
    <item id="other-svg" href="images/other.svg" media-type="image/svg+xml"/>
    </manifest><spine><itemref idref="page"/></spine></package>`
  );
  const xhtml = (body: string) =>
    `<?xml version="1.0" encoding="UTF-8"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>T</title></head><body>${body}</body></html>`;
  await fs.outputFile(
    path.join(book, "OPS/nav.xhtml"),
    xhtml('<nav epub:type="toc"><ol><li><a href="page.xhtml">Page</a></li></ol></nav>')
  );
  await fs.outputFile(
    path.join(book, "OPS/page.xhtml"),
    xhtml(
      `<p>Text</p><img src="${cover}" alt="Cover"/><img src="images/other.png" alt="Other"/><img src="images/other.svg" alt="Other"/>`
    )
  );
  const png = await noisyPng(2400, 1600);
  await fs.outputFile(path.join(book, "OPS/images/other.png"), png);
  await fs.outputFile(path.join(book, "OPS/images/other.svg"), SVG_COVER);
  await fs.outputFile(path.join(book, `OPS/${cover}`), options.svg ? SVG_COVER : png);
  const input = path.join(root, "input.epub");
  await compressEPUB(input, book);
  return {
    input,
    coverEntry: `OPS/${cover}`,
    coverBytes: options.svg ? Buffer.from(SVG_COVER) : png,
  };
}

function args(root: string, input: string, extra: Partial<Args> = {}): Args {
  return {
    input,
    output: path.join(root, "output.epub"),
    temp: path.join(root, "temp"),
    clean: true,
    "jpg-quality": 80,
    jpgQuality: 80,
    "png-quality": 0.6,
    pngQuality: 0.6,
    fonts: false,
    "author-workflow": false,
    authorWorkflow: false,
    repair: false,
    strict: false,
    profile: false,
    preset: "balanced",
    "max-image-dim": 1600,
    maxImageDim: 1600,
    "convert-png": true,
    convertPng: true,
    "lazy-loading": false,
    lazyLoading: false,
    lossless: false,
    doctor: false,
    inspect: false,
    "min-image-ssim": 0,
    minImageSsim: 0,
    lang: "en",
    _: [],
    $0: "epub-optimizer",
    ...extra,
  };
}

async function entries(file: string): Promise<Map<string, Buffer>> {
  const archive = await unzipper.Open.file(file);
  return new Map(
    await Promise.all(
      archive.files
        .filter((entry) => entry.type !== "Directory")
        .map(async (entry) => [entry.path, await entry.buffer()] as const)
    )
  );
}

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.mocked(validateEPUB).mockReset().mockResolvedValue(undefined);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(directories.splice(0).map((directory) => fs.remove(directory)));
});

async function tempRoot() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "epub-preserve-cover-"));
  directories.push(root);
  return root;
}

describe("--preserve-cover", () => {
  it.each(["epub3", "epub2", "both"] as const)(
    "keeps a %s-declared cover byte for byte while other images change",
    async (declaration) => {
      const root = await tempRoot();
      const book = await makeBook(root, { declaration });
      let report: PipelineReport | undefined;
      await optimizeEPUB(args(root, book.input, { preserveCover: true, convertWebp: true }), {
        onReport: (value) => (report = value),
      });
      const output = await entries(path.join(root, "output.epub"));
      expect(sha(output.get(book.coverEntry)!)).toBe(sha(book.coverBytes));
      // The same pixels under another name are resized and converted.
      expect(output.has("OPS/images/other.png")).toBe(false);
      expect(
        [...output.keys()].some((name) => /^OPS\/images\/other\.(jpe?g|webp)$/.test(name))
      ).toBe(true);
      expect(report?.steps.find((step) => step.name === "Verify preserved cover")?.status).toBe(
        "success"
      );
    }
  );

  it("keeps the colors of a preserved cover when other images become black and white", async () => {
    const root = await tempRoot();
    const book = await makeBook(root, { declaration: "epub3" });
    await optimizeEPUB(args(root, book.input, { preserveCover: true, grayscale: true }));
    const output = await entries(path.join(root, "output.epub"));
    expect(sha(output.get(book.coverEntry)!)).toBe(sha(book.coverBytes));
    const other = output.get("OPS/images/other.jpg") ?? output.get("OPS/images/other.png")!;
    const { channels } = await sharp(other).stats();
    expect(channels.every((channel) => channel.mean === channels[0]!.mean)).toBe(true);
  });

  it("changes the same cover without the option", async () => {
    const root = await tempRoot();
    const book = await makeBook(root, { declaration: "epub3" });
    let report: PipelineReport | undefined;
    await optimizeEPUB(args(root, book.input), { onReport: (value) => (report = value) });
    const output = await entries(path.join(root, "output.epub"));
    const cover = output.get(book.coverEntry) ?? output.get("OPS/images/cover.jpg");
    expect(cover && sha(cover)).not.toBe(sha(book.coverBytes));
    expect(report?.steps.find((step) => step.name === "Verify preserved cover")?.status).toBe(
      "skipped"
    );
  });

  it("leaves a declared SVG cover untouched while other SVGs are optimized", async () => {
    const root = await tempRoot();
    const book = await makeBook(root, { declaration: "epub3", svg: true });
    await optimizeEPUB(args(root, book.input, { preserveCover: true }));
    const output = await entries(path.join(root, "output.epub"));
    expect(output.get(book.coverEntry)?.toString()).toBe(SVG_COVER);
    expect(output.get("OPS/images/other.svg")!.length).toBeLessThan(SVG_COVER.length);
  });

  it("warns and continues when no cover is declared", async () => {
    const root = await tempRoot();
    const book = await makeBook(root, { declaration: "none" });
    const warn = vi.mocked(console.warn);
    await optimizeEPUB(args(root, book.input, { preserveCover: true }));
    expect(warn.mock.calls.flat().join("\n")).toMatch(/no cover image is declared/);
    expect(await fs.pathExists(path.join(root, "output.epub"))).toBe(true);
  });

  it("refuses to publish when the cover would change and keeps an existing output", async () => {
    const root = await tempRoot();
    const book = await makeBook(root, { declaration: "epub3" });
    const outputPath = path.join(root, "output.epub");
    await fs.writeFile(outputPath, "previous output");
    // Simulate a later step that rewrites the cover after the image steps.
    vi.mocked(validateEPUB).mockImplementation(async () => {
      throw new Error("validation must not run");
    });
    await expect(
      optimizeEPUB(args(root, book.input, { preserveCover: true }), {
        afterExtract: async (tempDir) => {
          // Runs after the snapshot: the change must be caught in the candidate.
          await fs.writeFile(path.join(tempDir, book.coverEntry), Buffer.from("changed"));
        },
      })
    ).rejects.toThrow(/Preserved cover image changed/);
    expect(validateEPUB).not.toHaveBeenCalled();
    expect(await fs.readFile(outputPath, "utf8")).toBe("previous output");
  });
});

describe("epub-cover helpers", () => {
  it("merges both declarations of one file and skips unsafe hrefs", async () => {
    const root = await tempRoot();
    await fs.outputFile(
      path.join(root, "META-INF/container.xml"),
      '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OPS/p.opf"/></rootfiles></container>'
    );
    await fs.outputFile(
      path.join(root, "OPS/p.opf"),
      '<package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata><meta name="cover" content="c"/></metadata><manifest><item id="c" href="img/c%20v.png" media-type="image/png" properties="cover-image"/><item id="bad" href="../../outside.png" media-type="image/png" properties="cover-image"/></manifest></package>'
    );
    await fs.outputFile(path.join(root, "OPS/img/c v.png"), Buffer.from([1, 2, 3]));
    const covers = await findDeclaredCovers(root);
    expect(covers).toEqual([
      {
        file: path.join(root, "OPS/img/c v.png"),
        href: "img/c%20v.png",
        mediaType: "image/png",
        declaredBy: ["cover-image", "meta-cover"],
      },
    ]);
    const hashes = await snapshotCoverBytes(root, covers);
    expect([...hashes.keys()]).toEqual(["OPS/img/c v.png"]);

    const archive = path.join(root, "a.epub");
    await compressEPUB(archive, root);
    await expect(assertCoversPreserved(archive, hashes)).resolves.toBeUndefined();
    await expect(
      assertCoversPreserved(archive, new Map([["OPS/img/missing.png", "x"]]))
    ).rejects.toThrow(/missing from the EPUB/);
  });
});
