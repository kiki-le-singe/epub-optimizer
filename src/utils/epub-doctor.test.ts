import { afterEach, describe, expect, it, vi } from "vitest";
import fs from "fs-extra";
import { randomBytes } from "node:crypto";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { compressEPUB } from "../processors/archive-processor.js";
import unzipper from "unzipper";
import { inspectExtractedEpub, printDoctorReport, runDoctor } from "./epub-doctor.js";

const tempDirs: string[] = [];

async function createOpaquePng(width: number, height: number): Promise<Buffer> {
  const pixels = Buffer.alloc(width * height * 3);

  for (let i = 0; i < pixels.length; i += 3) {
    const n = i / 3;
    const x = n % width;
    const y = Math.floor(n / width);
    pixels[i] = (x * 13 + y * 7) % 256;
    pixels[i + 1] = (x * 5 + y * 17) % 256;
    pixels[i + 2] = (x * 19 + y * 3) % 256;
  }

  return sharp(pixels, { raw: { width, height, channels: 3 } })
    .png()
    .toBuffer();
}

async function createExtractedFixture(): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "epub-doctor-"));
  tempDirs.push(root);

  await fs.ensureDir(path.join(root, "META-INF"));
  await fs.ensureDir(path.join(root, "OPS", "images", "a"));
  await fs.ensureDir(path.join(root, "OPS", "images", "b"));

  await fs.writeFile(
    path.join(root, "META-INF", "container.xml"),
    `<container><rootfiles><rootfile full-path="OPS/content.opf"/></rootfiles></container>`
  );
  await fs.writeFile(
    path.join(root, "OPS", "content.opf"),
    `<package version="3.0"><manifest>
      <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
      <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
      <item id="chapter" href="chapter.xhtml" media-type="application/xhtml+xml"/>
      <item id="photo-a" href="images/a/photo.png" media-type="image/png"/>
      <item id="photo-b" href="images/b/photo.png" media-type="image/png"/>
    </manifest><spine toc="ncx"><itemref idref="chapter"/></spine></package>`
  );
  await fs.writeFile(
    path.join(root, "OPS", "nav.xhtml"),
    `<html><body><nav><ol><li><a href="chapter.xhtml">Chapter</a></li></ol></nav></body></html>`
  );
  await fs.writeFile(
    path.join(root, "OPS", "toc.ncx"),
    `<ncx><navMap><navPoint><navLabel><text>Chapter</text></navLabel><content src="chapter.xhtml"/></navPoint></navMap></ncx>`
  );
  await fs.writeFile(
    path.join(root, "OPS", "chapter.xhtml"),
    `<html><body><img src="images/a/photo.png"/></body></html>`
  );

  const image = await createOpaquePng(1701, 32);
  await fs.writeFile(path.join(root, "OPS", "images", "a", "photo.png"), image);
  await fs.writeFile(path.join(root, "OPS", "images", "b", "photo.png"), image);

  return root;
}

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(tempDirs.splice(0).map((dir) => fs.remove(dir)));
});

describe("EPUB doctor", () => {
  it("reports OPF, navigation, references, image weight, and optimization risks", async () => {
    const root = await createExtractedFixture();
    const report = await inspectExtractedEpub(root, {
      input: "fixture.epub",
      archiveBytes: 1024 * 1024,
    });

    if (!report.analysisComplete) throw new Error("Expected a complete diagnosis");
    expect(report.optimization.blocked).toBe(false);
    expect(report.images.archivePercent).toBeNull();
    expect(report.weight).toBeNull();
    expect(report.opf).toMatchObject({
      path: "OPS/content.opf",
      version: "3.0",
      manifestItems: 5,
      spineItems: 1,
      contentDirectory: "OPS",
    });
    expect(report.navigation).toEqual({
      hasEpub3Nav: true,
      hasNcx: true,
      entries: 2,
    });
    expect(report.references.missing).toBe(0);
    expect(report.images.count).toBe(2);
    expect(report.images.duplicateBasenames).toEqual([
      {
        basename: "photo.png",
        hrefs: ["images/a/photo.png", "images/b/photo.png"],
      },
    ]);
    expect(report.images.largeRasterImages).toHaveLength(2);
    expect(report.risks.map((risk) => risk.code)).toEqual(
      expect.arrayContaining(["large-raster-images", "duplicate-image-basenames"])
    );
  });
  it("names images that cannot be decoded completely", async () => {
    const root = await createExtractedFixture();
    const options = { input: "fixture.epub", archiveBytes: 1024 * 1024 };
    const healthy = await inspectExtractedEpub(root, options);
    if (!healthy.analysisComplete) throw new Error("Expected a complete diagnosis");
    expect(healthy.images.damaged).toEqual([]);
    expect(healthy.risks.map((risk) => risk.code)).not.toContain("damaged-images");

    const file = path.join(root, "OPS/images/b/photo.png");
    const bytes = await fs.readFile(file);
    await fs.writeFile(file, bytes.subarray(0, bytes.length / 2));
    const report = await inspectExtractedEpub(root, options);
    if (!report.analysisComplete) throw new Error("Expected a complete diagnosis");
    expect(report.images.damaged).toEqual([
      { href: "images/b/photo.png", reason: "its data is incomplete or corrupt" },
    ]);
    expect(report.risks).toContainEqual(
      expect.objectContaining({ level: "warning", code: "damaged-images" })
    );
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    printDoctorReport(report);
    expect(log.mock.calls.flat().join("\n")).toContain(
      "Damaged or incomplete images:\n- images/b/photo.png: "
    );
  });

  it("lists images that no file mentions, without treating them as a warning", async () => {
    const root = await createExtractedFixture();
    const options = { input: "fixture.epub", archiveBytes: 1024 * 1024 };
    const opf = path.join(root, "OPS/content.opf");
    await fs.writeFile(path.join(root, "OPS/images/old.png"), await createOpaquePng(20, 20));
    await fs.writeFile(
      opf,
      (await fs.readFile(opf, "utf8")).replace(
        "</manifest>",
        '<item id="old" href="images/old.png" media-type="image/png"/></manifest>'
      )
    );
    const report = await inspectExtractedEpub(root, options);
    if (!report.analysisComplete) throw new Error("Expected a complete diagnosis");
    // b/photo.png shares its name with a used image, so it is not reported.
    expect(report.images.unused?.map(({ href }) => href)).toEqual(["images/old.png"]);
    expect(report.risks).toContainEqual(
      expect.objectContaining({ level: "info", code: "unused-images" })
    );
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    printDoctorReport(report);
    expect(log.mock.calls.flat().join("\n")).toContain(
      "Images that appear unused:\n- images/old.png: "
    );
  });

  it("reports the declared cover with its format, size and declaration", async () => {
    const root = await createExtractedFixture();
    const opf = path.join(root, "OPS/content.opf");
    const inspect = async () => {
      const report = await inspectExtractedEpub(root, {
        input: "fixture.epub",
        archiveBytes: 1024 * 1024,
      });
      if (!report.analysisComplete) throw new Error("Expected a complete diagnosis");
      return report;
    };
    expect((await inspect()).covers).toEqual([]);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    printDoctorReport(await inspect());
    expect(log.mock.calls.flat()).toContain("Cover: none declared in the OPF");

    await fs.writeFile(
      opf,
      (await fs.readFile(opf, "utf8"))
        .replace(
          "<manifest>",
          '<metadata><meta name="cover" content="photo-a"/></metadata><manifest>'
        )
        .replace(
          'id="photo-a" href="images/a/photo.png"',
          'id="photo-a" href="images/a/photo.png" properties="cover-image"'
        )
    );
    const report = await inspect();
    expect(report.covers).toEqual([
      expect.objectContaining({
        href: "images/a/photo.png",
        mediaType: "image/png",
        width: 1701,
        height: 32,
        exists: true,
        declaredBy: ["cover-image", "meta-cover"],
      }),
    ]);
    log.mockClear();
    printDoctorReport(report);
    expect(log.mock.calls.flat().join("\n")).toMatch(
      /Cover: images\/a\/photo\.png \(image\/png, .+, 1701x32; EPUB 3 cover-image \+ EPUB 2 meta cover\)/
    );
  });

  it("warns about WebP images, more strongly outside EPUB 3", async () => {
    const root = await createExtractedFixture();
    const opf = path.join(root, "OPS/content.opf");
    const inspect = () =>
      inspectExtractedEpub(root, { input: "fixture.epub", archiveBytes: 1024 * 1024 });
    const webpRisk = async () => {
      const report = await inspect();
      if (!report.analysisComplete) throw new Error("Expected a complete diagnosis");
      return report.risks.find((risk) => risk.code === "webp-images");
    };
    expect(await webpRisk()).toBeUndefined();

    await fs.writeFile(
      path.join(root, "OPS/images/a/page.webp"),
      await sharp({ create: { width: 8, height: 8, channels: 3, background: "#336699" } })
        .webp()
        .toBuffer()
    );
    await fs.writeFile(
      opf,
      (await fs.readFile(opf, "utf8")).replace(
        "</manifest>",
        '<item id="webp" href="images/a/page.webp" media-type="image/webp"/></manifest>'
      )
    );
    expect(await webpRisk()).toEqual({
      level: "info",
      code: "webp-images",
      message:
        "1 WebP image(s): older reading systems and some conversion services may not display them.",
    });

    await fs.writeFile(
      opf,
      (await fs.readFile(opf, "utf8")).replace('version="3.0"', 'version="2.0"')
    );
    expect(await webpRisk()).toMatchObject({ level: "warning", code: "webp-images" });
    expect((await webpRisk())!.message).toContain("not EPUB 3");
  });

  it("adds accessibility findings without mixing them into optimization risks", async () => {
    const lines: string[] = [];
    vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
      lines.push(args.join(" "));
    });
    const root = await createExtractedFixture();
    const archiveDir = await fs.mkdtemp(path.join(os.tmpdir(), "epub-doctor-a11y-"));
    tempDirs.push(archiveDir);
    const archive = path.join(archiveDir, "book.epub");
    const reportJson = path.join(archiveDir, "report.json");
    await compressEPUB(archive, root);

    const report = await runDoctor({ input: archive, reportJson });

    if (!report.analysisComplete) throw new Error("Expected a complete diagnosis");
    expect(report.accessibility.images).toEqual({
      total: 1,
      withoutTextAlternative: 1,
      emptyAlt: 0,
      withoutTextAlternativeImages: [{ document: "OPS/chapter.xhtml", src: "images/a/photo.png" }],
    });
    expect(report.accessibility.language.documentsWithoutLanguage).toEqual([
      "OPS/nav.xhtml",
      "OPS/chapter.xhtml",
    ]);
    expect(report.risks.some((risk) => risk.code.startsWith("a11y-"))).toBe(false);
    expect((await fs.readJson(reportJson)).accessibility).toEqual(report.accessibility);
    const output = lines.join("\n");
    expect(output).toContain("Accessibility (heuristic checks, not a conformance audit):");
    expect(output).toContain("Image text alternatives: 1 <img>, 1 missing, 0 empty (decorative)");
    expect(output).toContain("- no text alternative: OPS/chapter.xhtml -> images/a/photo.png");
    expect(output).toContain(
      "- [warning] 1 of 1 image(s) have no text alternative (alt attribute)."
    );
  });

  it.each(["OPS/chapter.xhtml", "OPS/content.opf", "OPS/resource.custom"])(
    "reports DTD blockers without interpreting XML metrics: %s",
    async (file) => {
      const root = await createExtractedFixture();
      await fs.writeFile(
        path.join(root, file),
        '<!DOCTYPE html [<!ENTITY custom "Example">]><html>&custom;</html>'
      );
      const report = await inspectExtractedEpub(root, {
        input: "fixture.epub",
        archiveBytes: 1000,
      });
      expect(report.analysisComplete).toBe(false);
      expect(report.optimization).toMatchObject({
        blocked: true,
        blockers: [{ code: "internal-dtd", level: "error" }],
      });
      expect(report.optimization.blockers[0].message).toContain(file);
      expect(report).not.toHaveProperty("content");
      expect(report).not.toHaveProperty("images");
    }
  );

  it("reports content DRM as a blocker but keeps font obfuscation inspectable", async () => {
    const root = await createExtractedFixture();
    const encryption = (algorithm: string, href: string) =>
      `<encryption><EncryptedData><EncryptionMethod Algorithm="${algorithm}"/><CipherData><CipherReference URI="${href}"/></CipherData></EncryptedData></encryption>`;
    await fs.writeFile(
      path.join(root, "META-INF/encryption.xml"),
      encryption("http://www.w3.org/2001/04/xmlenc#aes256-cbc", "OPS/chapter.xhtml")
    );
    const blocked = await inspectExtractedEpub(root, { input: "fixture.epub", archiveBytes: 1000 });
    expect(blocked.analysisComplete).toBe(false);
    expect(blocked.optimization.blockers.map((risk) => risk.code)).toEqual(["drm"]);
    await fs.writeFile(
      path.join(root, "META-INF/encryption.xml"),
      encryption("http://www.idpf.org/2008/embedding", "OPS/font.ttf")
    );
    const supported = await inspectExtractedEpub(root, {
      input: "fixture.epub",
      archiveBytes: 1000,
    });
    expect(supported.analysisComplete).toBe(true);
    expect(supported.optimization.blocked).toBe(false);
  });

  it("measures compressed image share once per archive resource, even with duplicate manifest references", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const root = await createExtractedFixture();
    const opf = path.join(root, "OPS/content.opf");
    await fs.writeFile(
      opf,
      (await fs.readFile(opf, "utf8")).replace(
        "</manifest>",
        '<item id="alias" href="images/a/photo.png" media-type="image/png"/><item id="svg" href="diagram.svg" media-type="image/svg+xml"/></manifest>'
      )
    );
    await fs.writeFile(
      path.join(root, "OPS/diagram.svg"),
      '<svg xmlns="http://www.w3.org/2000/svg">' +
        Array.from(
          { length: 4000 },
          (_, i) => `<rect x="${i % 100}" width="10" height="10"/>`
        ).join("") +
        "</svg>"
    );
    const archiveDir = await fs.mkdtemp(path.join(os.tmpdir(), "epub-doctor-zip-"));
    tempDirs.push(archiveDir);
    const archive = path.join(archiveDir, "book.epub");
    await compressEPUB(archive, root);
    const entries = (await unzipper.Open.file(archive)).files;
    const imageBytes = entries
      .filter((entry) => /\.(png|svg)$/.test(entry.path))
      .reduce((sum, entry) => sum + entry.compressedSize, 0);
    const inputBefore = await fs.readFile(archive);
    const report = await runDoctor({ input: archive });
    if (!report.analysisComplete) throw new Error("Expected complete image analysis");
    expect(report.images.totalBytes).toBeGreaterThan(report.archiveBytes);
    expect(report.images.compressedBytes).toBe(imageBytes);
    expect(report.images.archivePercent).toBeCloseTo((imageBytes / report.archiveBytes) * 100);
    expect(report.images.archivePercent).toBeLessThanOrEqual(100);
    const weight = report.weight!;
    expect(weight.categories.find(({ category }) => category === "images")).toMatchObject({
      files: 3,
      compressedBytes: imageBytes,
    });
    expect(
      weight.categories.reduce((sum, entry) => sum + entry.compressedBytes, weight.overheadBytes)
    ).toBe(report.archiveBytes);
    expect(weight.largest[0]?.path).toMatch(/^OPS\/images\/[ab]\/photo\.png$/);
    expect(await fs.readFile(archive)).toEqual(inputBefore);
  });

  it("says when fonts, audio or video weigh a lot, except for protected fonts", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const root = await createExtractedFixture();
    const opf = path.join(root, "OPS/content.opf");
    await fs.writeFile(
      opf,
      (await fs.readFile(opf, "utf8")).replace(
        "</manifest>",
        '<item id="font" href="body.bin" media-type="font/ttf"/><item id="sound" href="intro.mp3" media-type="audio/mpeg"/></manifest>'
      )
    );
    await fs.writeFile(path.join(root, "OPS/body.bin"), randomBytes(400_000));
    await fs.writeFile(path.join(root, "OPS/intro.mp3"), randomBytes(300_000));
    const archiveDir = await fs.mkdtemp(path.join(os.tmpdir(), "epub-doctor-heavy-"));
    tempDirs.push(archiveDir);
    const codes = async (name: string) => {
      const archive = path.join(archiveDir, name);
      await compressEPUB(archive, root);
      return (await runDoctor({ input: archive })).risks.map((risk) => risk.code);
    };
    expect(await codes("plain.epub")).toEqual(
      expect.arrayContaining(["media-heavy", "font-heavy"])
    );
    const printed = log.mock.calls.flat().join("\n");
    expect(printed).toMatch(/- Fonts: 391 KB \(\d+\.\d%\), 1 file\(s\)/);
    expect(printed).toContain("Heaviest files:\n- OPS/body.bin: 391 KB");

    await fs.writeFile(
      path.join(root, "META-INF/encryption.xml"),
      '<encryption><EncryptionMethod Algorithm="http://www.idpf.org/2008/embedding"/><CipherReference URI="OPS/body.bin"/></encryption>'
    );
    const protectedCodes = await codes("protected.epub");
    expect(protectedCodes).toContain("media-heavy");
    expect(protectedCodes).not.toContain("font-heavy");
  });

  it("writes a structured blocked diagnosis even when the OPF contains an internal DTD", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const root = await createExtractedFixture();
    await fs.writeFile(
      path.join(root, "OPS/content.opf"),
      '<!DOCTYPE package [<!ENTITY custom "Example">]><package>&custom;</package>'
    );
    const archiveDir = await fs.mkdtemp(path.join(os.tmpdir(), "epub-doctor-blocked-"));
    tempDirs.push(archiveDir);
    const archive = path.join(archiveDir, "book.epub");
    const reportJson = path.join(archiveDir, "report.json");
    await compressEPUB(archive, root);
    const report = await runDoctor({ input: archive, reportJson });
    expect(report.analysisComplete).toBe(false);
    expect(await fs.readJson(reportJson)).toEqual(report);
    expect(report.optimization.blockers[0].message).toContain("OPS/content.opf");
  });
});
