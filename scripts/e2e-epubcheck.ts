// @ts-expect-error Native Node TypeScript requires the source extension.
import { runValidationCorpus } from "./validation-corpus.ts";
// @ts-expect-error Native Node TypeScript requires the source extension.
import { assertWatchWorkflow } from "./watch-e2e.ts";
// @ts-expect-error Native Node TypeScript requires the source extension.
import { assertNativeUi } from "./ui-e2e.ts";
// @ts-expect-error Native Node TypeScript requires the source extension.
import { createFontFixture } from "./font-fixtures.ts";
// @ts-expect-error Native Node TypeScript requires the source extension.
import { saveDiagnostics } from "./ci-diagnostics.ts";
// @ts-expect-error Native Node TypeScript requires the source extension.
import { createAnimatedPng, createTransparentPng } from "./image-fixtures.ts";
import type { ImageQualityRecord } from "../src/utils/image-quality-record.js";
import { spawn, spawnSync } from "node:child_process";
import { createReadStream } from "node:fs";
import fs from "fs-extra";
import os from "node:os";
import path from "node:path";
import { Script } from "node:vm";
import { fileURLToPath, pathToFileURL } from "node:url";
import sharp from "sharp";
import unzipper from "unzipper";
import yazl from "yazl";
import * as cheerio from "cheerio";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, "..");
const pipelinePath = path.join(repoRoot, "dist", "src", "pipeline.js");
const epubcheckPath = path.resolve(
  repoRoot,
  process.env.EPUBCHECK_PATH ?? path.join("epubcheck", "epubcheck.jar")
);

// Photo-like content: smooth gradients and waves with light grain. The grain
// keeps the PNG above the 200 KB conversion threshold while JPEG stays above
// the default image quality guard, as real photographs do.
async function createOpaquePng(): Promise<Buffer> {
  const width = 1024;
  const height = 1024;
  const pixels = Buffer.alloc(width * height * 3);
  const clamp = (value: number) => Math.max(0, Math.min(255, Math.round(value)));
  let seed = 42;

  for (let i = 0; i < pixels.length; i += 3) {
    const n = i / 3;
    const x = n % width;
    const y = Math.floor(n / width);
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const grain = ((seed >>> 24) % 7) - 3;
    const wave = Math.sin(Math.hypot(x - 300, y - 500) / 40) * 50;
    pixels[i] = clamp(60 + (x / width) * 140 + wave + grain);
    pixels[i + 1] = clamp(40 + (y / height) * 160 - wave / 2 + grain);
    pixels[i + 2] = clamp(120 + Math.sin(x / 90) * 60 + grain);
  }

  return sharp(pixels, { raw: { width, height, channels: 3 } })
    .png()
    .toBuffer();
}

async function createFixtureEpubStructure(root: string): Promise<void> {
  const oebps = path.join(root, "OEBPS");
  await fs.ensureDir(path.join(root, "META-INF"));
  await fs.ensureDir(path.join(oebps, "chapters"));
  await fs.ensureDir(path.join(oebps, "images", "dupes"));
  await fs.ensureDir(path.join(oebps, "images", "encoded%dir"));
  await fs.ensureDir(path.join(oebps, "images"));
  await fs.ensureDir(path.join(oebps, "styles"));

  await fs.writeFile(path.join(root, "mimetype"), "application/epub+zip");
  await fs.writeFile(
    path.join(root, "META-INF", "container.xml"),
    `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>
`
  );

  await fs.writeFile(
    path.join(oebps, "content.opf"),
    `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="book-id">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="book-id">urn:uuid:123e4567-e89b-12d3-a456-426614174000</dc:identifier>
    <dc:title>EPUB Optimizer E2E Fixture</dc:title>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-06-03T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="cover" href="cover.xhtml" media-type="application/xhtml+xml"/>
    <item id="chapter-1" href="chapters/chapter-1.xhtml" media-type="application/xhtml+xml" properties="scripted"/>
    <item id="structure" href="chapters/structure.xhtml" media-type="application/xhtml+xml"/>
    <item id="typed" href="chapters/typed.content" media-type="application/xhtml+xml"/>
    <item id="styles" href="styles/book.css" media-type="text/css"/>
    <item id="photo" href="images/photo.png" media-type="image/png" properties="cover-image"/>
    <item id="encoded-photo" href="images/encoded%25dir/encoded%25photo.png" media-type="image/png"/>
    <item id="dupe-photo" href="images/dupes/photo.png" media-type="image/png"/>
    <item id="diagram" href="images/diagram.svg" media-type="image/svg+xml"/>
    <item id="animation" href="images/animation.png" media-type="image/png"/>
  </manifest>
  <spine>
    <itemref idref="cover"/>
    <itemref idref="chapter-1"/>
    <itemref idref="diagram" linear="no"/>
    <itemref idref="structure" linear="no"/>
    <itemref idref="typed" linear="no"/>
  </spine>
</package>
`
  );

  await fs.writeFile(
    path.join(oebps, "nav.xhtml"),
    `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
  <head><title>Contents</title></head>
  <body>
    <nav epub:type="toc" id="toc">
      <h1>Contents</h1>
      <ol>
        <li><a href="cover.xhtml">Cover</a></li>
        <li><a href="chapters/chapter-1.xhtml">Chapter 1</a></li>
      </ol>
    </nav>
  </body>
</html>
`
  );

  await fs.writeFile(
    path.join(oebps, "cover.xhtml"),
    `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
  <head><title>Cover</title></head>
  <body>
    Readable text must survive.
    <figure><img src="images/photo.png" alt="Cover image"/></figure>
  </body>
</html>
`
  );

  await fs.writeFile(
    path.join(oebps, "chapters", "chapter-1.xhtml"),
    `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
  <head>
    <title>Chapter 1</title>
    <link rel="stylesheet" type="text/css" href="../styles/book.css"/>
    <style id="inline-selector">section > h1 { font-family: "Georgia"; text-align: center; }</style>
    <style id="inline-modern">@layer base, theme; h1 { color: black; }</style>
    <style id="inline-cdata"><![CDATA[p::before { content: "<css>&"; }]]></style>
  </head>
  <body>
    <section epub:type="chapter">
      <h1>Chapter 1</h1>
      <p class="hero" style="">Nested XHTML image references should migrate safely.</p>
      <p class="poem">First line
    Second line</p>
      <p id="inline-attribute" style="font-family: &quot;Georgia&quot;; color: black;">Le café est déjà prêt — 日本語。</p>
      <p><a href="../images/diagram.svg#illustration">Illustration</a></p>
      <script><![CDATA[window.marker = "<br></br>";]]></script>
      <script type="text/javascript">//<![CDATA[
        function compare(a, b, c, d) { if (a < b && c > d) { return "<p>"; } return ""; }
      //]]></script>
      <script>window.terminator = \`\\x5d\\x5d\\x3e\`;</script>
      <script>while (window.poll());</script>
      <img id="attribute-regression" src="../images/photo.png" srcset="../images/photo.png 1x, ../images/photo.png 2x" alt="a > b"/>
      <img src="../images/encoded%25dir/encoded%25photo.png" srcset="../images/encoded%25dir/encoded%25photo.png 2x, ../images/dupes/photo.png 1x" alt="Encoded photo path"/>
      <img src="../images/dupes/photo.png" alt="Duplicate basename photo"/>
      <div style="background-image: url('../images/photo.png')">Inline style reference</div>
      <div style="background-image: url('../images/encoded%25dir/encoded%25photo.png')">Encoded inline style reference</div>
      <img src="../images/diagram.svg" alt="SVG wrapper"/>
      <img src="../images/animation.png" alt="Animated illustration"/>
    </section>
  </body>
</html>
`
  );

  await fs.writeFile(
    path.join(oebps, "styles", "book.css"),
    `.poem { white-space: pre-wrap; }
.hero {
  background-image: url("../images/photo.png");
}
.poster {
  background-image: image-set("../images/photo.png" 1x, url("../images/photo.png") 2x);
}
.encoded {
  background-image: url("../images/encoded%25dir/encoded%25photo.png");
}
.dupe {
  background-image: url("../images/dupes/photo.png");
}
`
  );

  await fs.writeFile(
    path.join(oebps, "chapters", "structure.xhtml"),
    `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
  <head><title>Preserved structure</title></head>
  <body><p itemscope="itemscope" itemtype="https://schema.org/Thing">Before <meta itemprop="name" content="Example"/>after.</p></body>
</html>
`
  );
  await fs.writeFile(
    path.join(oebps, "chapters", "typed.content"),
    `<!--${" ".repeat(2100)}--><html xmlns='http://www.w3.org/1999/xhtml'>
<head><title>Manifest-discovered XHTML</title><style>p { color: black; }</style></head>
<body><p style=""><span/>Text after an empty span.</p><!-- manifest-discovery-marker --></body></html>`
  );

  await fs.writeFile(
    path.join(oebps, "images", "diagram.svg"),
    `<svg id="illustration" xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="400" height="300" viewBox="0 0 400 300">
  <image href="photo.png" xlink:href="photo.png" width="400" height="300"/>
  <image href="encoded%25dir/encoded%25photo.png" xlink:href="encoded%25dir/encoded%25photo.png" x="10" y="10" width="120" height="90"/>
</svg>
`
  );

  const opaquePng = await createOpaquePng();
  await fs.writeFile(path.join(oebps, "images", "photo.png"), opaquePng);
  await fs.writeFile(path.join(oebps, "images", "dupes", "photo.png"), opaquePng);
  await fs.writeFile(path.join(oebps, "images", "encoded%dir", "encoded%photo.png"), opaquePng);
  await fs.writeFile(path.join(oebps, "images", "animation.png"), createAnimatedPng());
}

async function createAuthorFixtureEpubStructure(root: string): Promise<void> {
  await createFixtureEpubStructure(root);
  const oebps = path.join(root, "OEBPS");

  await fs.writeFile(
    path.join(oebps, "content.opf"),
    `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="book-id">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="book-id">urn:uuid:123e4567-e89b-12d3-a456-426614174001</dc:identifier>
    <dc:title>EPUB Optimizer Author Fixture</dc:title>
    <dc:language>en</dc:language>
    <meta property="dcterms:modified">2026-06-04T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
    <item id="cover" href="cover.xhtml" media-type="application/xhtml+xml"/>
    <item id="summary" href="chapter-2.xhtml" media-type="application/xhtml+xml"/>
    <item id="chapter-1" href="chapters/chapter-1.xhtml" media-type="application/xhtml+xml" properties="scripted"/>
    <item id="structure" href="chapters/structure.xhtml" media-type="application/xhtml+xml"/>
    <item id="typed" href="chapters/typed.content" media-type="application/xhtml+xml"/>
    <item id="styles" href="styles/book.css" media-type="text/css"/>
    <item id="photo" href="images/photo.png" media-type="image/png" properties="cover-image"/>
    <item id="encoded-photo" href="images/encoded%25dir/encoded%25photo.png" media-type="image/png"/>
    <item id="dupe-photo" href="images/dupes/photo.png" media-type="image/png"/>
    <item id="diagram" href="images/diagram.svg" media-type="image/svg+xml"/>
    <item id="animation" href="images/animation.png" media-type="image/png"/>
  </manifest>
  <spine toc="ncx">
    <itemref idref="cover" linear="no"/>
    <itemref idref="summary"/>
    <itemref idref="chapter-1"/>
    <itemref idref="structure" linear="no"/>
    <itemref idref="typed" linear="no"/>
  </spine>
</package>
`
  );

  await fs.writeFile(
    path.join(oebps, "nav.xhtml"),
    `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
  <head><title>Contents</title></head>
  <body><nav epub:type="toc"><ol>
    <li><a href="chapter-2.xhtml">Contents</a></li>
    <li><a href="chapters/chapter-1.xhtml">Chapter 1</a></li>
  </ol></nav></body>
</html>
`
  );

  await fs.writeFile(
    path.join(oebps, "chapter-2.xhtml"),
    `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
  <head><title>Contents</title></head>
  <body>
    <p class="p6"><a href="chapter-2.xhtml">Contents</a></p>
    <p class="p6"><a href="chapters/chapter-1.xhtml">Chapter 1</a></p>
    <p class="p7"><a href="chapters/chapter-1.xhtml#section-one">Section One</a></p>
    <p class="p7"><a href="chapters/chapter-1.xhtml#section-two">Section Two</a></p>
  </body>
</html>
`
  );

  await fs.writeFile(
    path.join(oebps, "chapters", "chapter-1.xhtml"),
    `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
  <head>
    <title>Chapter 1</title>
    <link rel="stylesheet" type="text/css" href="../styles/book.css"/>
  </head>
  <body>
    <section epub:type="chapter">
      <h1>Chapter 1</h1>
      <section id="section-one"><h2>Section One</h2><img id="attribute-regression" src="../images/photo.png" alt="a > b"/></section>
      <section id="section-two"><h2>Section Two</h2><img src="../images/diagram.svg" alt="Diagram"/></section>
      <img src="../images/animation.png" alt="Animated illustration"/>
      <script><![CDATA[window.marker = "<br></br>";]]></script>
    </section>
  </body>
</html>
`
  );

  await fs.writeFile(
    path.join(oebps, "toc.ncx"),
    `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head>
    <meta name="dtb:uid" content="urn:uuid:123e4567-e89b-12d3-a456-426614174001"/>
    <meta name="dtb:depth" content="1"/>
    <meta name="dtb:totalPageCount" content="0"/>
    <meta name="dtb:maxPageNumber" content="0"/>
  </head>
  <docTitle><text>EPUB Optimizer Author Fixture</text></docTitle>
  <navMap>
    <navPoint id="summary" playOrder="1"><navLabel><text>Contents</text></navLabel><content src="chapter-2.xhtml"/></navPoint>
    <navPoint id="chapter-1" playOrder="2"><navLabel><text>Chapter 1</text></navLabel><content src="chapters/chapter-1.xhtml"/></navPoint>
  </navMap>
</ncx>
`
  );
}

async function createConfiguredAuthorFixtureEpubStructure(root: string): Promise<void> {
  await createAuthorFixtureEpubStructure(root);
  const oebps = path.join(root, "OEBPS");
  const summaryPath = path.join(oebps, "chapter-2.xhtml");
  const configuredSummaryPath = path.join(oebps, "contents.xhtml");

  await fs.move(summaryPath, configuredSummaryPath);
  await fs.writeFile(
    configuredSummaryPath,
    (await fs.readFile(configuredSummaryPath, "utf8"))
      .replaceAll("chapter-2.xhtml", "contents.xhtml")
      .replaceAll('class="p6"', 'class="chapter-link"')
      .replaceAll('class="p7"', 'class="section-link"')
  );

  for (const fileName of ["content.opf", "nav.xhtml", "toc.ncx"]) {
    const filePath = path.join(oebps, fileName);
    let content = (await fs.readFile(filePath, "utf8")).replaceAll(
      "chapter-2.xhtml",
      "contents.xhtml"
    );
    if (fileName === "content.opf") {
      content = content
        .replace('id="cover" href="cover.xhtml"', 'id="front-cover" href="cover.xhtml"')
        .replace('idref="cover"', 'idref="front-cover"');
    }
    await fs.writeFile(filePath, content);
  }
}

/**
 * EPUB 2 publication using what XHTML 1.1 allows and EPUB 3 does not: named
 * character references. It also imports a sibling stylesheet and keeps a code
 * sample in a CDATA section.
 */
async function createLegacyFixtureEpubStructure(root: string): Promise<void> {
  const oebps = path.join(root, "OEBPS");
  await fs.ensureDir(path.join(root, "META-INF"));
  await fs.ensureDir(path.join(oebps, "styles"));

  await fs.writeFile(path.join(root, "mimetype"), "application/epub+zip");
  await fs.writeFile(
    path.join(root, "META-INF", "container.xml"),
    `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>
`
  );
  await fs.writeFile(
    path.join(oebps, "content.opf"),
    `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="book-id">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="book-id">urn:uuid:123e4567-e89b-12d3-a456-426614174002</dc:identifier>
    <dc:title>EPUB Optimizer Legacy Fixture</dc:title>
    <dc:language>fr</dc:language>
  </metadata>
  <manifest>
    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
    <item id="chapter" href="chapter.xhtml" media-type="application/xhtml+xml"/>
    <item id="main-styles" href="styles/main.css" media-type="text/css"/>
    <item id="base-styles" href="styles/base.css" media-type="text/css"/>
  </manifest>
  <spine toc="ncx">
    <itemref idref="chapter"/>
  </spine>
</package>
`
  );
  await fs.writeFile(
    path.join(oebps, "toc.ncx"),
    `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head>
    <meta name="dtb:uid" content="urn:uuid:123e4567-e89b-12d3-a456-426614174002"/>
    <meta name="dtb:depth" content="1"/>
    <meta name="dtb:totalPageCount" content="0"/>
    <meta name="dtb:maxPageNumber" content="0"/>
  </head>
  <docTitle><text>EPUB Optimizer Legacy Fixture</text></docTitle>
  <navMap>
    <navPoint id="chapter" playOrder="1"><navLabel><text>Chapitre 1</text></navLabel><content src="chapter.xhtml"/></navPoint>
  </navMap>
</ncx>
`
  );
  await fs.writeFile(
    path.join(oebps, "chapter.xhtml"),
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.1//EN" "http://www.w3.org/TR/xhtml11/DTD/xhtml11.dtd">
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="fr">
  <head>
    <title>Chapitre&nbsp;1</title>
    <link rel="stylesheet" type="text/css" href="styles/main.css"/>
  </head>
  <body>
    <h1>Chapitre&nbsp;1</h1>
    <p class="lead">Le caf&eacute; &mdash; na&iuml;ve &laquo;&nbsp;citation&nbsp;&raquo; &copy; 2020</p>
    <p class="angles" title="&lang;x&rang;">&lang;x&rang;</p>
    <pre><![CDATA[if (a < b && c > d) { print("<tag>"); }]]></pre>
  </body>
</html>
`
  );
  await fs.writeFile(
    path.join(oebps, "styles", "main.css"),
    `@import "base.css";
.lead { font-style: italic; }
`
  );
  await fs.writeFile(
    path.join(oebps, "styles", "base.css"),
    `body { margin: 1em; font-family: serif; }
h1 { text-align: center; }
`
  );
}

async function addDirectoryRecursive(
  zipFile: yazl.ZipFile,
  sourceDir: string,
  zipPath = ""
): Promise<void> {
  const entries = await fs.readdir(sourceDir);

  for (const entry of entries) {
    if (entry === "mimetype") continue;

    const fullPath = path.join(sourceDir, entry);
    const entryZipPath = zipPath ? `${zipPath}/${entry}` : entry;
    const stats = await fs.stat(fullPath);

    if (stats.isDirectory()) {
      await addDirectoryRecursive(zipFile, fullPath, entryZipPath);
    } else {
      zipFile.addFile(fullPath, entryZipPath, {
        compress: true,
        compressionLevel: 9,
      });
    }
  }
}

async function createEpub(outputPath: string, sourceDir: string): Promise<void> {
  const zipFile = new yazl.ZipFile();
  zipFile.addFile(path.join(sourceDir, "mimetype"), "mimetype", {
    compress: false,
    forceZip64Format: false,
  });
  await addDirectoryRecursive(zipFile, sourceDir);

  await new Promise<void>((resolve, reject) => {
    zipFile.outputStream
      .pipe(fs.createWriteStream(outputPath))
      .on("close", resolve)
      .on("error", reject);
    zipFile.end();
  });
}

async function extractEpub(epubPath: string, outputDir: string): Promise<void> {
  await fs.remove(outputDir);
  await fs.ensureDir(outputDir);
  await createReadStream(epubPath)
    .pipe(unzipper.Extract({ path: outputDir }))
    .promise();
}

function withJavaFallback(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const homebrewJavaBin = "/opt/homebrew/opt/openjdk/bin";
  if (fs.existsSync(path.join(homebrewJavaBin, "java"))) {
    return {
      ...env,
      PATH: `${homebrewJavaBin}${path.delimiter}${env.PATH ?? ""}`,
    };
  }
  return env;
}

function assertPrerequisites(env: NodeJS.ProcessEnv): void {
  if (!fs.existsSync(pipelinePath)) {
    throw new Error(`Compiled pipeline not found at ${pipelinePath}. Run pnpm build first.`);
  }

  if (!fs.existsSync(epubcheckPath)) {
    throw new Error(
      `EPUBCheck not found at ${epubcheckPath}. Install it locally or use the Docker workflow.`
    );
  }

  const javaCheck = spawnSync("java", ["-version"], { env, stdio: "ignore" });
  if (javaCheck.status !== 0) {
    throw new Error("Java runtime not found. Install Java or add it to PATH before running E2E.");
  }
}

async function assertMarkupPreserved(contentDir: string): Promise<void> {
  const structure = await fs.readFile(path.join(contentDir, "chapters", "structure.xhtml"), "utf8");
  const $structure = cheerio.load(structure, { xmlMode: true });
  if ($structure("p").length !== 1 || $structure("p > meta[itemprop='name']").length !== 1) {
    throw new Error("XHTML element nesting must survive HTML minification rules.");
  }
  const typed = await fs.readFile(path.join(contentDir, "chapters", "typed.content"), "utf8");
  const $typed = cheerio.load(typed, { xmlMode: true });
  if (
    typed.includes("manifest-discovery-marker") ||
    $typed("p > span").length !== 1 ||
    $typed("span").text() !== "" ||
    $typed("p").text() !== "Text after an empty span."
  ) {
    throw new Error("Manifest-discovered XHTML must be optimized with XML semantics.");
  }
  const animation = await fs.readFile(path.join(contentDir, "images", "animation.png"));
  if (!animation.equals(createAnimatedPng())) {
    throw new Error("APNG frames, timing, loop and original bytes must survive optimization.");
  }
  const opf = await fs.readFile(path.join(contentDir, "content.opf"), "utf8");
  if (!opf.includes('href="images/animation.png" media-type="image/png"')) {
    throw new Error("The animated PNG manifest entry must be preserved.");
  }
  const cover = await fs.readFile(path.join(contentDir, "cover.xhtml"), "utf8");
  if (!cover.includes("Readable text must survive.")) {
    throw new Error("Text directly inside body must survive optimization and repair.");
  }
  const chapter = await fs.readFile(path.join(contentDir, "chapters", "chapter-1.xhtml"), "utf8");
  const $ = cheerio.load(chapter, { xmlMode: true });
  if ($("#attribute-regression").attr("alt") !== "a > b") {
    throw new Error("Quoted attribute values must survive XHTML normalization.");
  }
  if (!$("script").text().includes('"<br></br>"')) {
    throw new Error(
      "Valid scripts and literal markup strings must survive optimization and repair."
    );
  }
}

async function assertContentPreserved(contentDir: string): Promise<void> {
  await assertMarkupPreserved(contentDir);
  const chapter = await fs.readFile(path.join(contentDir, "chapters", "chapter-1.xhtml"), "utf8");
  if (!chapter.includes("First line\n    Second line")) {
    throw new Error("Whitespace controlled by external CSS must survive optimization.");
  }
  if (!chapter.includes("//<![CDATA[") || !chapter.includes("if (a < b && c > d)")) {
    throw new Error("CDATA-wrapped scripts must keep their wrapper and operators.");
  }
  if (!chapter.includes("window.terminator = `\\x5d\\x5d\\x3e`;")) {
    throw new Error("Script minification must not introduce a CDATA terminator in XML text.");
  }
  const $ = cheerio.load(chapter, { xmlMode: true });
  if (!$("#inline-selector").text().includes("section>h1{font-family:Georgia;")) {
    throw new Error("Inline CSS child selectors and quoted font names must survive optimization.");
  }
  if ($("#inline-modern").text() !== "@layer base, theme; h1 { color: black; }") {
    throw new Error("Unsupported inline CSS must be preserved instead of partially minified.");
  }
  if (!chapter.includes('<![CDATA[p::before { content: "<css>&"; }]]>')) {
    throw new Error("CDATA-wrapped inline CSS must keep its wrapper and content.");
  }
  if ($("#inline-attribute").attr("style") !== 'font-family: "Georgia"; color: black;') {
    throw new Error("Escaped quotes in style attributes must survive optimization.");
  }
  if (!chapter.includes("Le café est déjà prêt — 日本語。")) {
    throw new Error("UTF-8 prose must not expand into numeric references during minification.");
  }
  const pollScript = $("script")
    .map((_, element) => $(element).text())
    .get()
    .find((code) => code.includes("window.poll"));
  if (!pollScript) throw new Error("Script minification must preserve the empty loop.");
  new Script(pollScript);
  const svg = await fs.readFile(path.join(contentDir, "images", "diagram.svg"), "utf8");
  if (!svg.includes('id="illustration"')) {
    throw new Error("Externally referenced SVG IDs must survive optimization.");
  }
  if (await fs.pathExists(path.join(contentDir, "..", ".epub-optimizer-temp.json"))) {
    throw new Error("Temporary ownership markers must not enter the EPUB archive.");
  }
}

async function assertOptimizedOutput(outputEpub: string, tempDir: string): Promise<void> {
  const inspectedDir = path.join(tempDir, "inspect");
  await extractEpub(outputEpub, inspectedDir);

  const contentDir = path.join(inspectedDir, "OEBPS");
  await assertContentPreserved(contentDir);
  const photoPng = path.join(contentDir, "images", "photo.png");
  const photoJpg = path.join(contentDir, "images", "photo.jpg");
  const dupePhotoPng = path.join(contentDir, "images", "dupes", "photo.png");
  const dupePhotoJpg = path.join(contentDir, "images", "dupes", "photo.jpg");
  const encodedPhotoPng = path.join(contentDir, "images", "encoded%dir", "encoded%photo.png");
  const encodedPhotoJpg = path.join(contentDir, "images", "encoded%dir", "encoded%photo.jpg");

  for (const pngPath of [photoPng, dupePhotoPng, encodedPhotoPng]) {
    if (await fs.pathExists(pngPath)) {
      throw new Error(`Expected original PNG to be removed after safe conversion: ${pngPath}`);
    }
  }
  for (const jpgPath of [photoJpg, dupePhotoJpg, encodedPhotoJpg]) {
    if (!(await fs.pathExists(jpgPath))) {
      throw new Error(`Expected converted JPEG to exist in optimized EPUB: ${jpgPath}`);
    }
  }

  const filesToInspect = [
    path.join(contentDir, "content.opf"),
    path.join(contentDir, "cover.xhtml"),
    path.join(contentDir, "chapters", "chapter-1.xhtml"),
    path.join(contentDir, "styles", "book.css"),
    path.join(contentDir, "images", "diagram.svg"),
  ];

  for (const filePath of filesToInspect) {
    const content = await fs.readFile(filePath, "utf8");
    if (content.includes("photo.png")) {
      throw new Error(`Expected all photo.png references to be rewritten in ${filePath}.`);
    }
  }

  const opf = await fs.readFile(path.join(contentDir, "content.opf"), "utf8");
  for (const href of [
    "images/photo.jpg",
    "images/dupes/photo.jpg",
    "images/encoded%25dir/encoded%25photo.jpg",
  ]) {
    if (!opf.includes(`href="${href}"`)) {
      throw new Error(`Expected OPF manifest to point to ${href}.`);
    }
  }
  if (!opf.includes('media-type="image/jpeg"')) {
    throw new Error("Expected OPF manifest to update converted images to image/jpeg.");
  }

  const chapter = await fs.readFile(path.join(contentDir, "chapters", "chapter-1.xhtml"), "utf8");
  if (!chapter.includes("<script")) {
    throw new Error("Expected generic optimization to preserve valid scripted EPUB content.");
  }
  for (const reference of [
    "../images/encoded%25dir/encoded%25photo.jpg",
    "../images/dupes/photo.jpg",
  ]) {
    if (!chapter.includes(reference)) {
      throw new Error(`Expected nested XHTML reference to be rewritten: ${reference}`);
    }
  }

  const css = await fs.readFile(path.join(contentDir, "styles", "book.css"), "utf8");
  for (const reference of [
    "../images/encoded%25dir/encoded%25photo.jpg",
    "../images/dupes/photo.jpg",
  ]) {
    if (!css.includes(reference)) {
      throw new Error(`Expected CSS reference to be rewritten: ${reference}`);
    }
  }

  const svg = await fs.readFile(path.join(contentDir, "images", "diagram.svg"), "utf8");
  if (!svg.includes("encoded%25dir/encoded%25photo.jpg")) {
    throw new Error("Expected SVG href/xlink image reference with encoded path to be rewritten.");
  }
}

async function assertLosslessOutput(outputEpub: string, tempDir: string): Promise<void> {
  const inspectedDir = path.join(tempDir, "inspect-lossless");
  await extractEpub(outputEpub, inspectedDir);

  const contentDir = path.join(inspectedDir, "OEBPS");
  await assertContentPreserved(contentDir);
  if (!(await fs.pathExists(path.join(contentDir, "images", "photo.png")))) {
    throw new Error("Expected lossless preset to preserve photo.png.");
  }
  if (await fs.pathExists(path.join(contentDir, "images", "photo.jpg"))) {
    throw new Error("Expected lossless preset not to create photo.jpg.");
  }

  const opf = await fs.readFile(path.join(contentDir, "content.opf"), "utf8");
  if (!opf.includes('href="images/photo.png"') || !opf.includes('media-type="image/png"')) {
    throw new Error("Expected lossless preset to preserve the PNG manifest entry.");
  }
}

async function assertLegacyOutput(outputEpub: string, tempDir: string): Promise<void> {
  const inspectedDir = path.join(tempDir, "inspect-legacy");
  await extractEpub(outputEpub, inspectedDir);

  const contentDir = path.join(inspectedDir, "OEBPS");
  const chapter = await fs.readFile(path.join(contentDir, "chapter.xhtml"), "utf8");
  const $ = cheerio.load(chapter, { xmlMode: true });
  if ($("p.lead").text() !== "Le café — naïve «\u00a0citation\u00a0» © 2020") {
    throw new Error("Named character references must keep the characters they stand for.");
  }
  if ($("p.angles").text() !== "\u2329x\u232a" || $("p.angles").attr("title") !== "\u2329x\u232a") {
    throw new Error("Named angle brackets must keep their XHTML 1.1 character values.");
  }
  if ($("pre").text() !== 'if (a < b && c > d) { print("<tag>"); }') {
    throw new Error("Text in a CDATA section must survive optimization.");
  }
  const css = await fs.readFile(path.join(contentDir, "styles", "main.css"), "utf8");
  if (!/@import\s+(?:url\()?["']?base\.css/.test(css)) {
    throw new Error("Stylesheet @import rules must survive optimization.");
  }
}

async function assertAuthorOutput(outputEpub: string, tempDir: string): Promise<void> {
  const inspectedDir = path.join(tempDir, "inspect-author");
  await extractEpub(outputEpub, inspectedDir);

  const contentDir = path.join(inspectedDir, "OEBPS");
  await assertMarkupPreserved(contentDir);
  const chapter = await fs.readFile(path.join(contentDir, "chapters", "chapter-1.xhtml"), "utf8");
  if (!chapter.includes('loading="lazy"')) {
    throw new Error("Expected author preset to enable lazy loading.");
  }

  const opf = await fs.readFile(path.join(contentDir, "content.opf"), "utf8");
  if (!opf.includes('idref="cover" linear="yes"')) {
    throw new Error("Expected author preset to apply the cover structure update.");
  }

  const summary = await fs.readFile(path.join(contentDir, "chapter-2.xhtml"), "utf8");
  if (summary.includes('href="chapter-2.xhtml"') || !summary.includes('href="cover.xhtml"')) {
    throw new Error("Expected author preset to replace the summary self-link with a cover link.");
  }

  const nav = await fs.readFile(path.join(contentDir, "nav.xhtml"), "utf8");
  if (
    !nav.includes('href="cover.xhtml"') ||
    !nav.includes('href="chapters/chapter-1.xhtml#section-one"')
  ) {
    throw new Error("Expected author preset to add cover and subsection EPUB3 navigation entries.");
  }

  const ncx = await fs.readFile(path.join(contentDir, "toc.ncx"), "utf8");
  const $ncx = cheerio.load(ncx, { xmlMode: true });
  const playOrders = $ncx("navMap navPoint")
    .map((_, element) => $ncx(element).attr("playOrder"))
    .get();
  if (playOrders.join(",") !== playOrders.map((_, index) => String(index + 1)).join(",")) {
    throw new Error("Expected author preset to keep NCX playOrder sequential.");
  }
  if ($ncx('meta[name="dtb:depth"]').attr("content") !== "2") {
    throw new Error("Expected author preset to update NCX navigation depth.");
  }
  if (
    $ncx('content[src="cover.xhtml"]').length !== 1 ||
    $ncx('content[src="chapters/chapter-1.xhtml#section-one"]').length !== 1
  ) {
    throw new Error("Expected author preset to add cover and subsection NCX entries.");
  }
}

async function assertSizeRegression(
  inputEpub: string,
  outputEpub: string,
  maxOutputRatio: number
): Promise<void> {
  const [inputStats, outputStats] = await Promise.all([fs.stat(inputEpub), fs.stat(outputEpub)]);
  const ratio = outputStats.size / inputStats.size;
  if (ratio > maxOutputRatio) {
    throw new Error(
      `Output size regression: ${(ratio * 100).toFixed(1)}% of input exceeds ${(maxOutputRatio * 100).toFixed(1)}% limit.`
    );
  }
}

async function assertConfiguredAuthorOutput(outputEpub: string, tempDir: string): Promise<void> {
  const inspectedDir = path.join(tempDir, "inspect-configured-author");
  await extractEpub(outputEpub, inspectedDir);
  const contentDir = path.join(inspectedDir, "OEBPS");
  await assertMarkupPreserved(contentDir);

  const opf = await fs.readFile(path.join(contentDir, "content.opf"), "utf8");
  if (!opf.includes('idref="front-cover" linear="yes"')) {
    throw new Error("Expected configured author cover spine id to become linear.");
  }

  const summary = await fs.readFile(path.join(contentDir, "contents.xhtml"), "utf8");
  if (summary.includes('href="contents.xhtml"') || !summary.includes('href="cover.xhtml"')) {
    throw new Error("Expected configured author summary mapping to be applied.");
  }

  const nav = await fs.readFile(path.join(contentDir, "nav.xhtml"), "utf8");
  if (!nav.includes('class="toc-cover"') || !nav.includes('class="toc-section"')) {
    throw new Error("Expected configured author navigation classes to be applied.");
  }
}

interface E2ERunResult {
  outputEpub: string;
  report: {
    preset?: string;
    strict?: boolean;
    success?: boolean;
    steps?: Array<{ name?: string; status?: string }>;
    content?: {
      before?: { images?: number; contentDocuments?: number };
      after?: { images?: number; contentDocuments?: number };
      integrity?: { valid?: boolean; issues?: string[] };
    };
    imageQuality?: { images: ImageQualityRecord[] };
  };
}

type PnpmWorkflowScript =
  "optimize" | "optimize:author" | "optimize:clean" | "optimize:lossless" | "optimize:repair";

function runPnpmScript(script: PnpmWorkflowScript, args: string[], env: NodeJS.ProcessEnv) {
  const pnpmExecPath = process.env.npm_execpath;
  const command = pnpmExecPath
    ? process.execPath
    : process.platform === "win32"
      ? "pnpm.cmd"
      : "pnpm";
  const commandArgs = pnpmExecPath ? [pnpmExecPath, script, ...args] : [script, ...args];

  return spawnSync(command, commandArgs, {
    cwd: repoRoot,
    env,
    stdio: "inherit",
  });
}

function assertStepStatus(
  report: E2ERunResult["report"],
  stepName: string,
  expectedStatus: "success" | "skipped"
): void {
  const step = report.steps?.find(({ name }) => name === stepName);
  if (step?.status !== expectedStatus) {
    throw new Error(
      `Expected ${stepName} to be ${expectedStatus}, received ${step?.status ?? "missing"}.`
    );
  }
}

async function runPnpmWorkflowCase(
  runDir: string,
  inputEpub: string,
  name: string,
  script: PnpmWorkflowScript,
  expectClean: boolean,
  extraArgs: string[] = []
): Promise<E2ERunResult> {
  const outputEpub = path.join(runDir, `${name}.epub`);
  const extractDir = path.join(runDir, `extract-${name}`);
  const reportPath = path.join(runDir, `report-${name}.json`);
  const result = runPnpmScript(
    script,
    [
      "-i",
      inputEpub,
      "-o",
      outputEpub,
      "--temp",
      extractDir,
      "--report-json",
      reportPath,
      ...extraArgs,
    ],
    withJavaFallback(process.env)
  );

  if (result.status !== 0) {
    throw new Error(`pnpm ${script} E2E failed with exit ${result.status ?? "unknown"}.`);
  }
  if (!(await fs.pathExists(outputEpub))) {
    throw new Error(`Expected pnpm ${script} optimized EPUB output to exist.`);
  }
  const tempExists = await fs.pathExists(extractDir);
  if (expectClean && tempExists) {
    throw new Error(`Expected pnpm ${script} to remove the extraction temp directory.`);
  }
  if (!expectClean && !tempExists) {
    throw new Error(`Expected pnpm ${script} to keep the extraction temp directory.`);
  }

  const report = (await fs.readJson(reportPath)) as E2ERunResult["report"];
  if (report.success !== true) {
    throw new Error(`Expected pnpm ${script} JSON pipeline report to record a successful run.`);
  }
  if (report.content?.integrity?.valid !== true) {
    throw new Error(`Expected pnpm ${script} JSON report to record valid content integrity.`);
  }

  return { outputEpub, report };
}

async function assertConcurrentDefaultsAndTimeout(runDir: string, input: string): Promise<void> {
  // Exercise the default package-relative validator from an unrelated cwd.
  // An explicit EPUBCHECK_PATH remains supported for custom installations.
  const env = withJavaFallback(process.env);
  const run = (args: string[]): Promise<number | null> =>
    new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [pipelinePath, ...args], {
        cwd: runDir,
        env,
        stdio: "ignore",
        timeout: 60_000,
      });
      child.on("error", reject);
      child.on("close", resolve);
    });
  // A benign filename must not become a processing warning in strict mode.
  const names = ["concurrent-a", "warning"];
  const statuses = await Promise.all(
    names.map((name) =>
      run([
        "-i",
        input,
        "-o",
        `${name}.epub`,
        "--preset",
        "lossless",
        "--strict",
        "--report-json",
        `${name}.json`,
        ...(name === "warning" ? ["--no-clean"] : []),
      ])
    )
  );
  if (statuses.some((status) => status !== 0))
    throw new Error("Concurrent default CLI runs failed.");
  const reports = await Promise.all(
    names.map((name) => fs.readJson(path.join(runDir, `${name}.json`)))
  );
  if (!reports[0].tempDir || reports[0].tempDir === reports[1].tempDir)
    throw new Error("Default temporary paths must be distinct.");
  if (await fs.pathExists(reports[0].tempDir))
    throw new Error("Expected a successful run to remove its temporary files by default.");
  if (!(await fs.pathExists(reports[1].tempDir)))
    throw new Error("Expected --no-clean to retain temporary files.");
  const output = path.join(runDir, "timeout.epub");
  await fs.writeFile(output, "previous-output");
  const status = await run([
    "-i",
    input,
    "-o",
    output,
    "--preset",
    "lossless",
    "--validation-timeout",
    "1",
    "--report-json",
    "timeout.json",
  ]);
  const report = await fs.readJson(path.join(runDir, "timeout.json"));
  if (status === 0 || !String(report.error).includes("time limit"))
    throw new Error("Expected an EPUBCheck timeout.");
  if (!(await fs.pathExists(report.tempDir)))
    throw new Error("Expected a failed run to retain its temporary files.");
  if ((await fs.readFile(output, "utf8")) !== "previous-output")
    throw new Error("Timeout overwrote previous output.");
  if ((await fs.readdir(runDir)).some((name) => name.startsWith(".timeout.candidate-")))
    throw new Error("Timeout left a candidate archive behind.");
}

async function assertLocalizedWarnings(runDir: string, fixtureDir: string): Promise<void> {
  const root = path.join(runDir, "locale-fixture");
  await fs.copy(fixtureDir, root);
  const opf = path.join(root, "OEBPS", "content.opf");
  await fs.writeFile(
    opf,
    (await fs.readFile(opf, "utf8")).replace(
      "urn:uuid:123e4567-e89b-12d3-a456-426614174000",
      "urn:uuid:not-a-valid-uuid"
    )
  );
  const input = path.join(runDir, "locale-input.epub");
  await createEpub(input, root);

  for (const language of ["fr", "ja"]) {
    for (const strict of [false, true]) {
      const name = `locale-${language}-${strict ? "strict" : "normal"}`;
      const output = path.join(runDir, `${name}.epub`);
      const reportPath = path.join(runDir, `${name}.json`);
      const htmlPath = path.join(runDir, `${name}.html`);
      if (strict) await fs.writeFile(output, "previous-output");
      const result = spawnSync(
        process.execPath,
        [
          pipelinePath,
          "-i",
          input,
          "-o",
          output,
          "--preset",
          "lossless",
          "--report-json",
          reportPath,
          "--report-html",
          htmlPath,
          ...(strict ? ["--strict"] : []),
        ],
        {
          cwd: runDir,
          env: {
            ...withJavaFallback(process.env),
            JAVA_TOOL_OPTIONS: `-Duser.language=${language}`,
          },
          encoding: "utf8",
          timeout: 60_000,
        }
      );
      const log = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
      await fs.writeFile(path.join(runDir, `${name}.log`), log);
      if (result.error) throw result.error;
      if (!/Messages:\s*0 fatals?\s*\/\s*0 errors?\s*\/\s*1 warnings?/.test(log)) {
        throw new Error(
          `Expected one English EPUBCheck warning with JVM language ${language}.\n${log}`
        );
      }
      const report = await fs.readJson(reportPath);
      const diagnostics = report.validation;
      const warning = diagnostics?.messages?.find(
        (message: { severity: string }) => message.severity === "WARNING"
      );
      if (
        diagnostics?.source !== "json" ||
        typeof diagnostics.checkerVersion !== "string" ||
        diagnostics.totals?.warnings !== 1 ||
        !warning?.code ||
        !warning.locations?.some((location: { path: string }) => location.path)
      ) {
        throw new Error("Structured EPUBCheck warning diagnostics are missing from the report.");
      }
      const html = await fs.readFile(htmlPath, "utf8");
      if (!html.includes("EPUBCheck diagnostics") || !html.includes(warning.code))
        throw new Error("Detailed EPUBCheck warning is missing from the HTML report.");
      const validation = report.steps.find(
        (step: { name: string }) => step.name === "Validate candidate EPUB"
      );
      if (strict) {
        if (
          result.status === 0 ||
          report.success ||
          validation?.status !== "failed" ||
          !validation?.messages?.includes("EPUBCheck reported 1 warning(s).")
        ) {
          throw new Error(`Strict mode accepted EPUBCheck warnings with JVM language ${language}.`);
        }
        if ((await fs.readFile(output, "utf8")) !== "previous-output") {
          throw new Error("Strict warning failure overwrote the previous output.");
        }
        if ((await fs.readdir(runDir)).some((file) => file.startsWith(`.${name}.candidate-`))) {
          throw new Error("Strict warning failure left a candidate archive behind.");
        }
      } else if (
        result.status !== 0 ||
        !report.success ||
        validation?.status !== "success" ||
        !validation?.messages?.includes("EPUBCheck reported 1 warning(s).")
      ) {
        throw new Error(`Non-strict mode did not report and accept the expected warning.\n${log}`);
      }
    }
  }
}

async function assertAuthorWarningRejected(runDir: string, input: string): Promise<void> {
  const configPath = path.join(runDir, "missing-cover.json");
  await fs.writeJson(configPath, { coverSpineId: "missing-cover" });
  const output = path.join(runDir, "author-incomplete.epub");
  const reportPath = path.join(runDir, "author-incomplete.json");
  await fs.writeFile(output, "previous-output");
  const result = spawnSync(
    process.execPath,
    [
      pipelinePath,
      "-i",
      input,
      "-o",
      output,
      "--preset",
      "author",
      "--strict",
      "--author-config",
      configPath,
      "--report-json",
      reportPath,
    ],
    { cwd: runDir, env: withJavaFallback(process.env), encoding: "utf8", timeout: 60_000 }
  );
  const log = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
  await fs.writeFile(path.join(runDir, "author-incomplete.log"), log);
  if (result.error) throw result.error;
  const report = await fs.readJson(reportPath);
  const warning = "Warning: No cover reference found in spine section of OPF file";
  if (
    result.status === 0 ||
    report.success ||
    !report.steps.some(
      (step: { messages: string[]; status: string }) =>
        step.status === "failed" && step.messages.includes(warning)
    )
  ) {
    throw new Error(`Strict author mode did not reject and record its cover warning.\n${log}`);
  }
  if ((await fs.readFile(output, "utf8")) !== "previous-output") {
    throw new Error("Strict author warning failure overwrote the previous output.");
  }
}

async function assertBatchWorkflow(runDir: string, input: string): Promise<void> {
  const source = path.join(runDir, "batch-input");
  const output = path.join(runDir, "batch-output");
  await fs.ensureDir(source);
  await fs.ensureDir(output);
  await fs.copyFile(input, path.join(source, "a-valid.epub"));
  await fs.writeFile(path.join(source, "b-invalid.epub"), "not an EPUB archive");
  await fs.copyFile(input, path.join(source, "c-valid.EPUB"));
  await fs.writeFile(path.join(output, "b-invalid-optimized.epub"), "previous-output");
  const inputBytes = await fs.readFile(input);
  const htmlPath = path.join(runDir, "batch.html");
  const jsonPath = path.join(runDir, "batch.json");
  const result = spawnSync(
    process.execPath,
    [
      pipelinePath,
      "--batch",
      source,
      "--jobs",
      "2",
      "--output-dir",
      output,
      "--preset",
      "lossless",
      "--clean",
      "--report-json",
      jsonPath,
      "--report-html",
      htmlPath,
    ],
    {
      cwd: runDir,
      env: withJavaFallback(process.env),
      encoding: "utf8",
      timeout: 120_000,
    }
  );
  if (result.error) throw result.error;
  const report = await fs.readJson(jsonPath);
  if (
    result.status !== 1 ||
    report.success ||
    report.total !== 3 ||
    report.succeeded !== 2 ||
    report.failed !== 1 ||
    report.books.map((book: { success: boolean }) => book.success).join(",") !== "true,false,true"
  ) {
    throw new Error(
      `Batch did not continue after its invalid EPUB.\n${result.stdout}\n${result.stderr}`
    );
  }
  if (
    (await fs.readFile(path.join(output, "b-invalid-optimized.epub"), "utf8")) !== "previous-output"
  )
    throw new Error("Failed batch book replaced an existing output.");
  for (const name of ["a-valid", "c-valid"]) {
    const detail = await fs.readJson(path.join(output, "reports", `${name}.json`));
    if (await fs.pathExists(detail.tempDir))
      throw new Error("Successful batch book retained its temporary directory despite --clean.");
    const html = await fs.readFile(path.join(output, "reports", `${name}.html`), "utf8");
    if (!html.includes("Output publication: <strong>completed</strong>"))
      throw new Error("Batch is missing its validated per-book HTML report.");
    await assertLosslessOutput(
      path.join(output, `${name}-optimized.epub`),
      path.join(runDir, `inspect-batch-${name}`)
    );
  }
  if (
    !(await fs.readFile(path.join(source, "a-valid.epub"))).equals(inputBytes) ||
    !(await fs.readFile(path.join(source, "c-valid.EPUB"))).equals(inputBytes)
  )
    throw new Error("Batch changed an original EPUB.");
  if (!(await fs.readFile(htmlPath, "utf8")).includes("Batch optimization report"))
    throw new Error("Missing batch HTML summary.");
  const successOnly = path.join(runDir, "batch-success");
  await fs.ensureDir(successOnly);
  await fs.copyFile(input, path.join(successOnly, "valid.epub"));
  const configFile = path.join(runDir, "batch-config.json");
  await fs.writeJson(configFile, {
    batch: "batch-success",
    "output-dir": "batch-success-output",
    preset: "lossless",
    clean: true,
    jobs: 2,
  });
  const success = spawnSync(process.execPath, [pipelinePath, "--config", configFile], {
    cwd: repoRoot,
    env: withJavaFallback(process.env),
    encoding: "utf8",
    timeout: 60_000,
  });
  if (success.error) throw success.error;
  if (success.status !== 0)
    throw new Error(`Successful batch exited nonzero.\n${success.stdout}\n${success.stderr}`);
  console.log(
    "Batch workflows preserve inputs and existing failed outputs, continue after failures, and generate per-book reports and summaries."
  );
}

async function assertPublicApiValidation(runDir: string, input: string): Promise<void> {
  const entry = path.join(runDir, "public-api.mjs");
  const apiUrl = pathToFileURL(path.join(repoRoot, "dist/src/index.js")).href;
  await fs.writeFile(
    entry,
    `const { optimizeEPUB } = await import(${JSON.stringify(apiUrl)}); await optimizeEPUB();\n`
  );
  const inputBefore = await fs.readFile(input);
  for (const mode of ["valid", "missing-validator", "timeout"]) {
    const name = `api-${mode}`;
    const output = path.join(runDir, `${name}.epub`);
    const temp = path.join(runDir, `extract-${name}`);
    const reportPath = path.join(runDir, `${name}.json`);
    await fs.writeFile(output, "previous-output");
    const result = spawnSync(
      process.execPath,
      [
        entry,
        "-i",
        input,
        "-o",
        output,
        "--temp",
        temp,
        "--preset",
        "lossless",
        "--clean",
        "--report-json",
        reportPath,
        ...(mode === "timeout" ? ["--validation-timeout", "1"] : []),
      ],
      {
        cwd: runDir,
        env: withJavaFallback({
          ...process.env,
          EPUBCHECK_PATH:
            mode === "missing-validator"
              ? path.join(runDir, "absent-validator.jar")
              : epubcheckPath,
        }),
        encoding: "utf8",
        timeout: 60_000,
      }
    );
    const log = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
    await fs.writeFile(path.join(runDir, `${name}.log`), log);
    if (result.error) throw result.error;
    const report = await fs.readJson(reportPath);
    const validation = report.steps.find(
      (step: { name: string }) => step.name === "Validate candidate EPUB"
    );
    if (mode === "valid") {
      if (result.status !== 0 || !report.success || validation?.status !== "success") {
        throw new Error(`Public API did not validate and publish its candidate.\n${log}`);
      }
      if (
        report.validation?.source !== "json" ||
        report.validation.exitCode !== 0 ||
        report.validation.totals?.errors !== 0
      )
        throw new Error("Successful API report is missing structured EPUBCheck results.");
      if (await fs.pathExists(temp))
        throw new Error("Successful API run did not clean its temporary directory.");
      await assertLosslessOutput(output, path.join(runDir, "api-inspection"));
    } else {
      if (
        result.status === 0 ||
        report.success ||
        (await fs.readFile(output, "utf8")) !== "previous-output" ||
        // A missing validator stops the run before anything is extracted.
        (mode === "missing-validator"
          ? report.steps.length !== 0 || (await fs.pathExists(temp))
          : validation?.status !== "failed" || !(await fs.pathExists(temp)))
      ) {
        throw new Error(
          `Public API validation failure did not preserve existing output and diagnostics: ${mode}.\n${log}`
        );
      }
      if (
        mode === "missing-validator" &&
        !report.validation?.diagnosticsError?.includes("EPUBCheck was not found at")
      )
        throw new Error(`Expected an explanation of the missing validator.\n${log}`);
      if (mode === "timeout" && !String(report.error).includes("time limit")) {
        throw new Error(`Expected an API EPUBCheck timeout.\n${log}`);
      }
      if (
        mode === "timeout" &&
        (report.validation?.exitCode !== null ||
          report.validation.source !== "unavailable" ||
          !report.validation.diagnosticsError?.includes("time limit"))
      )
        throw new Error("API timeout diagnostics are missing or misleading.");
    }
    if (
      !(await fs.readFile(input)).equals(inputBefore) ||
      (await fs.readdir(runDir)).some((file) => file.startsWith(`.${name}.candidate-`))
    ) {
      throw new Error("Public API changed the input or left a candidate archive behind.");
    }
  }
  console.log(
    "Public API validates candidates before publication and preserves existing outputs on validation failures and timeouts."
  );
}

async function assertInternalDtdRejected(runDir: string, fixtureDir: string): Promise<void> {
  const root = path.join(runDir, "dtd-fixture");
  await fs.copy(fixtureDir, root);
  const relativeChapter = path.join("OEBPS", "chapters", "chapter-1.xhtml");
  const chapter = path.join(root, relativeChapter);
  const original = (await fs.readFile(chapter, "utf8"))
    .replace("?>", '?>\n<!DOCTYPE html [<!ENTITY copy "Éditions Exemple">]>')
    .replace("</body>", "<p>Publié par &copy;.</p></body>");
  await fs.writeFile(chapter, original);
  const input = path.join(runDir, "dtd-input.epub");
  await createEpub(input, root);
  const inputBytes = await fs.readFile(input);
  const validation = spawnSync("java", ["-jar", epubcheckPath, input], {
    env: withJavaFallback(process.env),
    encoding: "utf8",
    timeout: 60_000,
  });
  await fs.writeFile(
    path.join(runDir, "dtd-input-validation.log"),
    `${validation.stdout ?? ""}\n${validation.stderr ?? ""}`
  );
  if (validation.error) throw validation.error;
  if (validation.status !== 0)
    throw new Error("The generated internal-DTD input must pass EPUBCheck.");

  const doctorPath = path.join(runDir, "dtd-doctor.json");
  const doctor = spawnSync(
    process.execPath,
    [pipelinePath, "--doctor", "-i", input, "--report-json", doctorPath],
    {
      cwd: runDir,
      encoding: "utf8",
      timeout: 60_000,
    }
  );
  if (doctor.error) throw doctor.error;
  const diagnosis = await fs.readJson(doctorPath);
  if (
    doctor.status !== 0 ||
    diagnosis.analysisComplete !== false ||
    !diagnosis.optimization?.blocked ||
    diagnosis.optimization.blockers[0]?.code !== "internal-dtd" ||
    diagnosis.content ||
    diagnosis.images
  ) {
    throw new Error(
      "Doctor did not report the internal-DTD blocker without unsupported content metrics."
    );
  }

  for (const mode of ["balanced", "lossless", "repair", "author"]) {
    for (const strict of [false, true]) {
      const name = `dtd-${mode}-${strict ? "strict" : "normal"}`;
      const output = path.join(runDir, `${name}.epub`);
      const temp = path.join(runDir, `extract-${name}`);
      const reportPath = path.join(runDir, `${name}.json`);
      await fs.writeFile(output, "previous-output");
      const result = spawnSync(
        process.execPath,
        [
          pipelinePath,
          "-i",
          input,
          "-o",
          output,
          "--temp",
          temp,
          "--clean",
          "--report-json",
          reportPath,
          ...(mode === "repair" ? ["--repair"] : ["--preset", mode]),
          ...(strict ? ["--strict"] : []),
        ],
        { cwd: runDir, env: withJavaFallback(process.env), encoding: "utf8", timeout: 60_000 }
      );
      const log = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
      await fs.writeFile(path.join(runDir, `${name}.log`), log);
      if (result.error) throw result.error;
      const report = await fs.readJson(reportPath);
      const analysis = report.steps.find(
        (step: { name: string }) => step.name === "Analyze EPUB structure"
      );
      if (
        result.status === 0 ||
        report.success ||
        analysis?.status !== "failed" ||
        !String(report.error).includes("Internal DTD subsets are not supported") ||
        !String(report.error).includes("OEBPS/chapters/chapter-1.xhtml")
      ) {
        throw new Error(`Expected explicit internal-DTD refusal in ${name}.\n${log}`);
      }
      if (
        report.steps.some((step: { name: string }) =>
          [
            "Analyze input content",
            "Optimize HTML/CSS",
            "Repair XHTML",
            "Create candidate EPUB",
          ].includes(step.name)
        )
      ) {
        throw new Error(`Internal DTD refusal happened after content processing in ${name}.`);
      }
      if (
        (await fs.readFile(output, "utf8")) !== "previous-output" ||
        !(await fs.readFile(input)).equals(inputBytes)
      ) {
        throw new Error(`Internal DTD refusal modified the input or existing output in ${name}.`);
      }
      if ((await fs.readFile(path.join(temp, relativeChapter), "utf8")) !== original) {
        throw new Error(`Internal DTD refusal changed the extracted chapter in ${name}.`);
      }
      if ((await fs.readdir(runDir)).some((file) => file.startsWith(`.${name}.candidate-`))) {
        throw new Error(`Internal DTD refusal left a candidate archive behind in ${name}.`);
      }
    }
  }
  console.log(
    "Internal DTD refusal preserved input, existing output and extracted text in all presets, with and without strict mode."
  );
}

async function assertPngBackground(runDir: string, fixtureDir: string): Promise<void> {
  const source = path.join(runDir, "transparent-fixture");
  await fs.copy(fixtureDir, source);
  const png = await createTransparentPng();
  await fs.writeFile(path.join(source, "OEBPS/images/photo.png"), png);
  const input = path.join(runDir, "transparent-input.epub");
  await createEpub(input, source);
  const read = async (epub: string, file: string) => {
    const zip = await unzipper.Open.file(epub);
    const entry = zip.files.find((entry) => entry.path === file);
    if (!entry) throw new Error(`Missing ${file} in ${epub}`);
    return entry.buffer();
  };
  const baseline = await runPnpmWorkflowCase(
    runDir,
    input,
    "transparent-default",
    "optimize",
    true,
    ["--strict", "--clean"]
  );
  const baselinePng = await read(baseline.outputEpub, "OEBPS/images/photo.png");
  if (!(await sharp(baselinePng).metadata()).hasAlpha)
    throw new Error("Default balanced optimization must retain PNG transparency.");
  const clearPixel = await sharp(baselinePng)
    .extract({ left: 10, top: 10, width: 1, height: 1 })
    .toColourspace("srgb")
    .ensureAlpha()
    .raw()
    .toBuffer();
  if (clearPixel[3] !== 0)
    throw new Error("Default balanced optimization changed a transparent pixel to an opaque one.");

  const assertFlattened = async (output: string) => {
    const jpeg = await read(output, "OEBPS/images/photo.jpg");
    if ((await sharp(jpeg).metadata()).hasAlpha) throw new Error("Flattened JPEG still has alpha.");
    const pixel = await sharp(jpeg)
      .extract({ left: 10, top: 10, width: 1, height: 1 })
      .raw()
      .toBuffer();
    if ([32, 64, 96].some((value, channel) => Math.abs((pixel[channel] ?? Infinity) - value) > 5))
      throw new Error("Explicit PNG background did not reach the encoded pixels.");
    const opf = (await read(output, "OEBPS/content.opf")).toString();
    if (!/href="images\/photo.jpg"[^>]*media-type="image\/jpeg"/.test(opf))
      throw new Error("Flattened PNG manifest reference was not updated.");
    const cover = (await read(output, "OEBPS/cover.xhtml")).toString();
    if (!cover.includes('src="images/photo.jpg"'))
      throw new Error("Flattened cover reference was not updated.");
    if (
      !(await read(output, "OEBPS/images/animation.png")).equals(
        await fs.readFile(path.join(source, "OEBPS/images/animation.png"))
      )
    )
      throw new Error("PNG background changed animated PNG bytes.");
  };
  const flattened = await runPnpmWorkflowCase(
    runDir,
    input,
    "transparent-flattened",
    "optimize",
    true,
    ["--strict", "--clean", "--png-background", "#204060"]
  );
  await assertFlattened(flattened.outputEpub);
  const lossless = await runPnpmWorkflowCase(
    runDir,
    input,
    "transparent-lossless",
    "optimize:lossless",
    true,
    ["--strict", "--clean"]
  );
  if (!(await read(lossless.outputEpub, "OEBPS/images/photo.png")).equals(png))
    throw new Error("Lossless processing changed transparent PNG bytes.");

  const batchInput = path.join(runDir, "transparent-batch-input");
  const batchOutput = path.join(runDir, "transparent-batch-output");
  await fs.ensureDir(batchInput);
  await fs.copyFile(input, path.join(batchInput, "alpha.epub"));
  const batch = runPnpmScript(
    "optimize",
    [
      "--batch",
      batchInput,
      "--output-dir",
      batchOutput,
      "--strict",
      "--clean",
      "--png-background",
      "#204060",
    ],
    withJavaFallback(process.env)
  );
  if (batch.status !== 0) throw new Error("Batch PNG background E2E failed.");
  await assertFlattened(path.join(batchOutput, "alpha-optimized.epub"));

  for (const flags of [
    ["--png-background", "#ffffff00"],
    ["--png-background", "#ffffff", "--preset", "lossless"],
    ["--png-background", "#ffffff", "--no-convert-png"],
  ]) {
    const output = path.join(runDir, "invalid-background.epub");
    const temp = path.join(runDir, "invalid-background-temp");
    await fs.writeFile(output, "previous output");
    const invalid = spawnSync(
      process.execPath,
      [pipelinePath, "-i", input, "-o", output, "--temp", temp, ...flags],
      { env: withJavaFallback(process.env), encoding: "utf8" }
    );
    if (
      invalid.status !== 1 ||
      !invalid.stderr.includes("--png-background") ||
      (await fs.readFile(output, "utf8")) !== "previous output" ||
      (await fs.pathExists(temp))
    )
      throw new Error(
        "Invalid PNG background options changed an output or created extraction state."
      );
  }
  console.log(
    "PNG background E2E passed: opt-in pixels/references, default alpha, lossless bytes, APNG preservation, batch propagation and preflight refusal."
  );
}

async function assertFontOutput(output: string, runDir: string, changed = true): Promise<void> {
  const archive = await unzipper.Open.file(output);
  const font = archive.files.find((entry) => entry.path === "OPS/Fonts/fixture.ttf");
  if (!font) throw new Error("Font missing from optimized EPUB");
  const actual = await font.buffer();
  const original = await fs.readFile(path.join(repoRoot, "scripts/fixtures/fonts/fixture.ttf"));
  if (changed ? actual.length >= original.length : !actual.equals(original))
    throw new Error("Unexpected optimized font bytes");
  await fs.writeJson(path.join(runDir, "font-e2e-check.json"), {
    changed,
    beforeBytes: original.length,
    afterBytes: actual.length,
  });
}

async function assertFontSubsetting(runDir: string): Promise<void> {
  const root = path.join(runDir, "font-fixture");
  const input = path.join(runDir, "font-input.epub");
  await createFontFixture(root);
  await createEpub(input, root);
  const enabled = await runPnpmWorkflowCase(runDir, input, "fonts-enabled", "optimize", true, [
    "--strict",
    "--clean",
    "--fonts",
  ]);
  await assertFontOutput(enabled.outputEpub, runDir);
  const defaults = await runPnpmWorkflowCase(runDir, input, "fonts-default", "optimize", true, [
    "--strict",
    "--clean",
  ]);
  await assertFontOutput(defaults.outputEpub, runDir, false);
  const badInput = path.join(runDir, "font-invalid.epub");
  await fs.writeFile(path.join(root, "OPS/Fonts/fixture.ttf"), "invalid font bytes");
  await createEpub(badInput, root);
  const previous = path.join(runDir, "font-previous.epub");
  await fs.writeFile(previous, "previous output");
  const failure = spawnSync(
    process.execPath,
    [
      pipelinePath,
      "-i",
      badInput,
      "-o",
      previous,
      "--fonts",
      "--strict",
      "--clean",
      "--temp",
      path.join(runDir, "font-failure-temp"),
    ],
    { cwd: repoRoot, env: withJavaFallback(process.env), encoding: "utf8", timeout: 60_000 }
  );
  if (failure.status === 0 || (await fs.readFile(previous, "utf8")) !== "previous output")
    throw new Error("Invalid font did not fail safely in strict mode");
  console.log(
    "Font E2E passed: opt-in subsetting, default preservation, strict EPUBCheck and content integrity."
  );
}

async function main(): Promise<void> {
  const env = withJavaFallback(process.env);
  assertPrerequisites(env);

  const runDir = await fs.mkdtemp(path.join(os.tmpdir(), "epub-optimizer-e2e-"));
  const fixtureDir = path.join(runDir, "fixture");
  const inputEpub = path.join(runDir, "input.epub");
  const authorFixtureDir = path.join(runDir, "author-fixture");
  const authorInputEpub = path.join(runDir, "author-input.epub");
  const configuredAuthorFixtureDir = path.join(runDir, "configured-author-fixture");
  const configuredAuthorInputEpub = path.join(runDir, "configured-author-input.epub");
  const authorConfigPath = path.join(runDir, "author-workflow.json");
  const legacyFixtureDir = path.join(runDir, "legacy-fixture");
  const legacyInputEpub = path.join(runDir, "legacy-input.epub");

  try {
    await createFixtureEpubStructure(fixtureDir);
    await createEpub(inputEpub, fixtureDir);
    await assertWatchWorkflow(runDir, inputEpub, pipelinePath, env);
    await createAuthorFixtureEpubStructure(authorFixtureDir);
    await createEpub(authorInputEpub, authorFixtureDir);
    await createConfiguredAuthorFixtureEpubStructure(configuredAuthorFixtureDir);
    await createEpub(configuredAuthorInputEpub, configuredAuthorFixtureDir);
    await createLegacyFixtureEpubStructure(legacyFixtureDir);
    await createEpub(legacyInputEpub, legacyFixtureDir);
    await runValidationCorpus(runDir, pipelinePath, env);
    await fs.writeJson(authorConfigPath, {
      summaryHref: "contents.xhtml",
      coverSpineId: "front-cover",
      chapterClasses: ["chapter-link"],
      sectionClasses: ["section-link"],
      summaryEntryClass: "chapter-link",
      coverNavClass: "toc-cover",
      sectionNavClass: "toc-section",
    });
    const uiAuthor = {
      input: configuredAuthorInputEpub,
      config: authorConfigPath,
      output: path.join(runDir, "ui-author-output.epub"),
    };
    const uiOutput = await assertNativeUi(runDir, inputEpub, env, undefined, uiAuthor);
    await assertOptimizedOutput(uiOutput, path.join(runDir, "ui-output-check"));
    await assertConfiguredAuthorOutput(uiAuthor.output, path.join(runDir, "ui-author-check"));

    await assertConcurrentDefaultsAndTimeout(runDir, inputEpub);
    await assertLocalizedWarnings(runDir, fixtureDir);
    await assertAuthorWarningRejected(runDir, authorInputEpub);
    await assertInternalDtdRejected(runDir, fixtureDir);
    await assertPublicApiValidation(runDir, inputEpub);
    await assertBatchWorkflow(runDir, inputEpub);
    await assertPngBackground(runDir, fixtureDir);
    await assertFontSubsetting(runDir);

    const balanced = await runPnpmWorkflowCase(runDir, inputEpub, "balanced", "optimize", false, [
      "--strict",
      "--report-html",
      path.join(runDir, "balanced.html"),
    ]);
    const html = await fs.readFile(path.join(runDir, "balanced.html"), "utf8");
    if (
      !html.includes("Output publication: <strong>completed</strong>") ||
      !html.includes("Resources before and after")
    )
      throw new Error("Missing validated HTML optimization report.");
    if (balanced.report.preset !== "balanced") {
      throw new Error("Expected default E2E report to use the balanced preset.");
    }
    assertStepStatus(balanced.report, "Repair XHTML", "skipped");
    assertStepStatus(balanced.report, "Author workflow", "skipped");
    assertStepStatus(balanced.report, "Validate text preservation", "success");
    await assertOptimizedOutput(balanced.outputEpub, runDir);

    const clean = await runPnpmWorkflowCase(runDir, inputEpub, "clean", "optimize:clean", true);
    assertStepStatus(clean.report, "Cleanup", "success");
    await assertOptimizedOutput(clean.outputEpub, runDir);

    const lossless = await runPnpmWorkflowCase(
      runDir,
      inputEpub,
      "lossless",
      "optimize:lossless",
      true,
      ["--clean"]
    );
    if (lossless.report.preset !== "lossless") {
      throw new Error("Expected lossless E2E report to record the lossless preset.");
    }
    await assertLosslessOutput(lossless.outputEpub, runDir);

    assertStepStatus(lossless.report, "Recompress PNG", "skipped");

    // Same preset with PNG recompression: a smaller file with identical pixels.
    const recompressed = await runPnpmWorkflowCase(
      runDir,
      inputEpub,
      "lossless-png",
      "optimize:lossless",
      true,
      ["--clean", "--strict", "--recompress-png"]
    );
    assertStepStatus(recompressed.report, "Recompress PNG", "success");
    await assertLosslessOutput(recompressed.outputEpub, runDir);
    const [sourcePhoto, recompressedPhoto] = await Promise.all(
      [inputEpub, recompressed.outputEpub].map(async (file) => {
        const archive = await unzipper.Open.file(file);
        return archive.files.find((entry) => entry.path.endsWith("images/photo.png"))!.buffer();
      })
    );
    const pixels = (file: Buffer) => sharp(file).raw().toBuffer();
    if (
      recompressedPhoto!.length >= sourcePhoto!.length ||
      !(await pixels(recompressedPhoto!)).equals(await pixels(sourcePhoto!))
    )
      throw new Error("PNG recompression E2E: expected a smaller photo.png with the same pixels.");

    // EPUBCheck must accept WebP resources in an EPUB 3 package; the cover keeps its format.
    const webp = await runPnpmWorkflowCase(runDir, inputEpub, "webp", "optimize", true, [
      "--strict",
      "--clean",
      "--convert-webp",
    ]);
    assertStepStatus(webp.report, "Convert images to WebP", "success");
    const webpArchive = await unzipper.Open.file(webp.outputEpub);
    const webpEntries = webpArchive.files.map((entry) => entry.path);
    const webpOpf = (
      await webpArchive.files.find((entry) => entry.path.endsWith(".opf"))!.buffer()
    ).toString("utf8");
    if (
      !webpEntries.some((entry) => entry.endsWith(".webp")) ||
      !webpOpf.includes('media-type="image/webp"') ||
      !/properties="cover-image"/.test(webpOpf) ||
      /<item[^>]*\.webp"[^>]*properties="cover-image"/.test(webpOpf)
    )
      throw new Error("WebP conversion E2E: expected WebP resources and an unconverted cover.");
    assertStepStatus(balanced.report, "Convert images to WebP", "skipped");

    // Single-channel images are valid resources; every re-encoded one must have lost its colors.
    const grayscale = await runPnpmWorkflowCase(runDir, inputEpub, "grayscale", "optimize", true, [
      "--strict",
      "--clean",
      "--grayscale",
    ]);
    const grayRecords = (grayscale.report.imageQuality?.images ?? []).filter(
      (image) => image.outcome !== "kept-original"
    );
    const grayArchive = await unzipper.Open.file(grayscale.outputEpub);
    if (grayRecords.length === 0) throw new Error("Grayscale E2E: expected changed images.");
    for (const image of grayRecords) {
      const name = image.convertedTo ?? image.path;
      const bytes = await grayArchive.files.find((entry) => entry.path === name)!.buffer();
      const { data, info } = await sharp(bytes)
        .flatten({ background: "#ffffff" })
        .toColourspace("srgb")
        .raw()
        .toBuffer({ resolveWithObject: true });
      const colored =
        info.channels === 3 &&
        data.some((value, index) => Math.abs(value - data[index - (index % 3)]!) > 3);
      if (colored || image.grayscale !== true)
        throw new Error(`Grayscale E2E: expected ${name} in black and white.`);
    }

    const repair = await runPnpmWorkflowCase(runDir, inputEpub, "repair", "optimize:repair", true, [
      "--clean",
    ]);
    assertStepStatus(repair.report, "Repair XHTML", "success");
    assertStepStatus(repair.report, "Author workflow", "skipped");
    await assertOptimizedOutput(repair.outputEpub, runDir);
    for (const file of ["chapter-1.xhtml", "typed.content"]) {
      const content = await fs.readFile(
        path.join(runDir, "inspect", "OEBPS", "chapters", file),
        "utf8"
      );
      const $ = cheerio.load(content, { xmlMode: true });
      if ($('[style=""]').length > 0) {
        throw new Error(`Repair must remove empty styles in nested, manifest-discovered ${file}.`);
      }
    }

    const author = await runPnpmWorkflowCase(
      runDir,
      authorInputEpub,
      "author",
      "optimize:author",
      true,
      ["--strict", "--lang", "en", "--clean"]
    );
    if (author.report.preset !== "author" || author.report.strict !== true) {
      throw new Error("Expected author E2E report to record author preset and strict mode.");
    }
    for (const stepName of ["Repair XHTML", "Author workflow"]) {
      assertStepStatus(author.report, stepName, "success");
    }
    await assertAuthorOutput(author.outputEpub, runDir);
    await assertSizeRegression(authorInputEpub, author.outputEpub, 0.75);

    const configuredAuthor = await runPnpmWorkflowCase(
      runDir,
      configuredAuthorInputEpub,
      "configured-author",
      "optimize:author",
      true,
      ["--strict", "--lang", "en", "--author-config", authorConfigPath, "--clean"]
    );
    if (configuredAuthor.report.preset !== "author" || configuredAuthor.report.strict !== true) {
      throw new Error(
        "Expected configured author E2E report to record author preset and strict mode."
      );
    }
    for (const stepName of ["Repair XHTML", "Author workflow"]) {
      assertStepStatus(configuredAuthor.report, stepName, "success");
    }
    await assertConfiguredAuthorOutput(configuredAuthor.outputEpub, runDir);

    const legacy = await runPnpmWorkflowCase(runDir, legacyInputEpub, "legacy", "optimize", true, [
      "--strict",
      "--clean",
    ]);
    assertStepStatus(legacy.report, "Validate text preservation", "success");
    await assertLegacyOutput(legacy.outputEpub, runDir);

    const legacyRepair = await runPnpmWorkflowCase(
      runDir,
      legacyInputEpub,
      "legacy-repair",
      "optimize:repair",
      true,
      ["--strict", "--clean"]
    );
    await assertLegacyOutput(legacyRepair.outputEpub, runDir);

    console.log(
      "Public pnpm workflows passed E2E validation: optimize, clean, lossless, repair, author, configured author, and legacy EPUB 2."
    );
  } finally {
    try {
      await saveDiagnostics(runDir, "local");
    } finally {
      await fs.remove(runDir);
    }
  }
}

function isEntryPoint(metaUrl: string): boolean {
  return process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href === metaUrl : false;
}

if (isEntryPoint(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}

export {
  assertAuthorOutput,
  assertFontOutput,
  assertConfiguredAuthorOutput,
  assertLosslessOutput,
  assertOptimizedOutput,
  assertSizeRegression,
  createAuthorFixtureEpubStructure,
  createConfiguredAuthorFixtureEpubStructure,
  createEpub,
  createFixtureEpubStructure,
};
