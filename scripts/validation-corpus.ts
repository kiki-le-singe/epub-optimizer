import fs from "fs-extra";
import { createHash } from "node:crypto";
import path from "node:path";
import { spawnSync } from "node:child_process";
import sharp from "sharp";
import unzipper from "unzipper";
// @ts-expect-error Native Node TypeScript requires the source extension.
import { createFontFixture } from "./font-fixtures.ts";
// @ts-expect-error Native Node TypeScript requires the source extension.
import { createEpub } from "./e2e-epubcheck.ts";

/** Generated fixtures only. Structural checks are not visual rendering certification. */
export async function runValidationCorpus(
  runDir: string,
  cli: string,
  env: NodeJS.ProcessEnv
): Promise<void> {
  const root = path.join(runDir, "corpus");
  const fixed = path.join(root, "fixed-source");
  await createFontFixture(fixed);
  const opf = path.join(fixed, "OPS/book.opf"),
    chapter = path.join(fixed, "OPS/nested/ch.xhtml");
  await fs.writeFile(
    opf,
    (await fs.readFile(opf, "utf8"))
      .replace("</metadata>", '<meta property="rendition:layout">pre-paginated</meta></metadata>')
      .replace(
        "</manifest>",
        '<item id="page" href="images/page.png" media-type="image/png"/></manifest>'
      )
  );
  await fs.writeFile(
    chapter,
    (await fs.readFile(chapter, "utf8"))
      .replace("</head>", '<meta name="viewport" content="width=2200,height=1100"/></head>')
      .replace(
        "</body>",
        '<img src="../images/page.png" alt="Generated page illustration"/></body>'
      )
  );
  await fs.ensureDir(path.join(fixed, "OPS/images"));
  const pixels = await sharp({
    create: { width: 2200, height: 1100, channels: 3, background: "#689ac4" },
  })
    .png()
    .toBuffer();
  await fs.writeFile(path.join(fixed, "OPS/images/page.png"), pixels);
  const fixedInput = path.join(root, "fixed.epub");
  await createEpub(fixedInput, fixed);
  const dtd = path.join(root, "dtd-source");
  await fs.copy(fixed, dtd);
  const dtdChapter = path.join(dtd, "OPS/nested/ch.xhtml");
  await fs.writeFile(
    dtdChapter,
    (await fs.readFile(dtdChapter, "utf8"))
      .replace("?>", '?><!DOCTYPE html [<!ENTITY phrase "Preserve this text">]>')
      .replace("<h1>", "<h1>&phrase; ")
  );
  const dtdInput = path.join(root, "internal-dtd.epub");
  await createEpub(dtdInput, dtd);
  // The IDPF algorithm hides the start of each font with a key made from the identifier.
  const hidden = path.join(root, "obfuscated-source");
  await createFontFixture(hidden);
  const hiddenFont = path.join(hidden, "OPS/Fonts/fixture.ttf");
  const key = createHash("sha1").update("urn:uuid:123e4567-e89b-12d3-a456-426614174000").digest();
  const obfuscated = Buffer.from(
    (await fs.readFile(hiddenFont)).map((byte, i) => (i < 1040 ? byte ^ key[i % 20]! : byte))
  );
  await fs.writeFile(hiddenFont, obfuscated);
  await fs.outputFile(
    path.join(hidden, "META-INF/encryption.xml"),
    '<?xml version="1.0"?><encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:enc="http://www.w3.org/2001/04/xmlenc#"><enc:EncryptedData><enc:EncryptionMethod Algorithm="http://www.idpf.org/2008/embedding"/><enc:CipherData><enc:CipherReference URI="OPS/Fonts/fixture.ttf"/></enc:CipherData></enc:EncryptedData></encryption>'
  );
  const hiddenInput = path.join(root, "obfuscated.epub");
  await createEpub(hiddenInput, hidden);
  // The local interface combines these flags: strict, except for the optimizer's own adaptations.
  const accepting = ["--preset", "balanced", "--strict", "--accept-adaptations"];
  const cases = [
    { name: "fixed-balanced", source: fixed, flags: ["--preset", "balanced"], success: true },
    {
      name: "fixed-lossless",
      source: fixed,
      flags: ["--preset", "lossless", "--strict"],
      success: true,
    },
    {
      name: "fixed-strict-warning",
      source: fixed,
      flags: ["--preset", "balanced", "--strict"],
      success: false,
      reason: /warning|fixed.layout/i,
    },
    { name: "fixed-accepted", source: fixed, flags: accepting, success: true },
    {
      name: "fixed-target-size",
      source: fixed,
      flags: [...accepting, "--target-size", "0.001"],
      success: true,
    },
    {
      name: "obfuscated-strict-warning",
      source: hidden,
      flags: ["--preset", "lossless", "--strict"],
      success: false,
      reason: /obfuscated/i,
    },
    { name: "obfuscated-accepted", source: hidden, flags: accepting, success: true },
    {
      name: "internal-dtd-refusal",
      source: dtd,
      flags: ["--preset", "lossless"],
      success: false,
      reason: /DTD|internal subset/i,
    },
  ];
  const inputs = new Map([
    [fixed, fixedInput],
    [hidden, hiddenInput],
    [dtd, dtdInput],
  ]);
  const adaptations: Record<string, string[]> = {
    "fixed-balanced": ["fixed-layout"],
    "fixed-accepted": ["fixed-layout"],
    "fixed-target-size": ["fixed-layout"],
    "obfuscated-accepted": ["protected-fonts"],
  };
  const summary = [];
  for (const item of cases) {
    const output = path.join(root, item.name + ".epub"),
      reportPath = path.join(root, item.name + ".json");
    const input = inputs.get(item.source)!;
    const originalInput = await fs.readFile(input);
    if (!item.success) await fs.writeFile(output, "previous validated output placeholder");
    const result = spawnSync(
      process.execPath,
      [
        cli,
        "-i",
        input,
        "-o",
        output,
        // Failed runs keep their temp directory for inspection; keep it out of the repo.
        "--temp",
        path.join(root, item.name + "-temp"),
        "--clean",
        "--report-json",
        reportPath,
        ...item.flags,
      ],
      { env, encoding: "utf8", timeout: 120000, maxBuffer: 16 * 1024 * 1024 }
    );
    if (result.error || (item.success ? result.status !== 0 : result.status !== 1))
      throw new Error(
        `Corpus ${item.name}: unexpected exit ${result.status}\n${result.stderr}\n${result.stdout}`
      );
    const report = await fs.readJson(reportPath);
    if (report.success !== item.success)
      throw new Error(`Corpus ${item.name}: incorrect report result`);
    if (!(await fs.readFile(input)).equals(originalInput))
      throw new Error(`Corpus ${item.name}: source changed`);
    if (item.success) {
      if (
        !report.content?.integrity?.valid ||
        report.validation?.exitCode !== 0 ||
        report.validation?.totals?.errors !== 0 ||
        report.validation?.totals?.warnings !== 0
      )
        throw new Error(`Corpus ${item.name}: validation or integrity failed`);
      if (String(report.adaptations ?? "") !== String(adaptations[item.name] ?? ""))
        throw new Error(`Corpus ${item.name}: incorrect adaptations in the report`);
      const target = report.targetSize;
      if (
        item.name === "fixed-target-size"
          ? target?.reached !== false || target.attempts.length !== 1
          : target !== undefined
      )
        throw new Error(`Corpus ${item.name}: incorrect target size in the report`);
      const archive = await unzipper.Open.file(output);
      if (item.source === fixed) {
        const image = archive.files.find((f) => /^OPS\/images\/page\.(png|jpg)$/.test(f.path));
        if (!image) throw new Error("Fixed-layout image disappeared");
        const bytes = await image.buffer(),
          metadata = await sharp(bytes).metadata();
        if (metadata.width !== 2200 || metadata.height !== 1100)
          throw new Error("Fixed-layout image was resized");
        if (item.name === "fixed-lossless" && !bytes.equals(pixels))
          throw new Error("Lossless image bytes changed");
      } else if (!archive.files.some((f) => f.path === "META-INF/encryption.xml"))
        throw new Error("Font protection data disappeared");
      const font = archive.files.find((f) => f.path === "OPS/Fonts/fixture.ttf");
      if (
        !font ||
        !(await font.buffer()).equals(
          await fs.readFile(path.join(item.source, "OPS/Fonts/fixture.ttf"))
        )
      )
        throw new Error("Default font bytes changed");
    } else {
      if ((await fs.readFile(output, "utf8")) !== "previous validated output placeholder")
        throw new Error(`Corpus ${item.name}: replaced existing output`);
      if (!item.reason?.test(String(report.error)))
        throw new Error(`Corpus ${item.name}: wrong rejection reason`);
    }
    summary.push({
      name: item.name,
      expectedSuccess: item.success,
      exitCode: result.status,
      validation: report.validation,
      integrity: report.content?.integrity?.valid,
      originalPreserved: true,
      sizes: report.sizes,
    });
  }
  await fs.writeJson(
    path.join(root, "corpus-summary.json"),
    {
      scope: "Generated fixtures; visual reading-system validation remains manual",
      cases: summary,
    },
    { spaces: 2 }
  );
  console.log(
    "Validation corpus passed: fixed-layout geometry, lossless bytes, font defaults, strict warning and DTD refusals preserve existing output, accepted adaptations are reported."
  );
}
