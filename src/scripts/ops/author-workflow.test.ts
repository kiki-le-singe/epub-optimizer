import { afterEach, describe, expect, it, vi } from "vitest";
import fs from "fs-extra";
import os from "node:os";
import path from "node:path";
import * as cheerio from "cheerio";
import {
  resolveAuthorWorkflowConfig,
  type AuthorWorkflowConfig,
} from "../../utils/author-workflow-config.js";
import { run as updateSummary } from "./update-summary-page.js";
import { run as updateToc } from "./update-toc-with-cover.js";
import { run as addSections } from "./add-chapter-sections-to-toc.js";
import { run as addCoverProperty } from "./add-cover-image-property.js";
import { prepareAuthorTextCheck } from "../../utils/author-text.js";
import { collectEpubTextSnapshot } from "../../utils/epub-text.js";
import { runStructureUpdates } from "./update-structure.js";

const directories: string[] = [];
const xhtml = (body: string) =>
  `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>Generated test book</title></head><body>${body}</body></html>`;

async function fixture(
  options: {
    nav?: boolean;
    ncx?: boolean;
    config?: Partial<AuthorWorkflowConfig>;
    nestedNavigation?: boolean;
  } = {}
) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "epub-author-regression-"));
  directories.push(root);
  const config = resolveAuthorWorkflowConfig(options.config);
  const content = path.join(root, "Book", "OPS");
  const opf = path.join(content, "package.opf");
  const nav = path.join(content, options.nestedNavigation ? "navigation/toc.xhtml" : "toc.xhtml");
  const ncx = path.join(content, options.nestedNavigation ? "navigation/toc.ncx" : "toc.ncx");
  const summary = path.join(content, config.summaryHref);
  const cover = path.join(content, config.coverHref);
  const chapter = path.join(content, "text/chapter-one.xhtml");
  const chapterTwo = path.join(content, "text/chapter-two.xhtml");
  const relative = (owner: string, target: string) =>
    encodeURI(path.relative(path.dirname(owner), target).split(path.sep).join("/"));
  await fs.outputFile(
    path.join(root, "META-INF/container.xml"),
    '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="Book/OPS/package.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'
  );
  await fs.outputFile(
    opf,
    `<package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata/><manifest>
    <item id="${config.coverSpineId}" href="${encodeURI(config.coverHref)}" media-type="application/xhtml+xml"/>
    <item id="summary" href="${encodeURI(config.summaryHref)}" media-type="application/xhtml+xml"/>
    <item id="one" href="text/chapter-one.xhtml" media-type="application/xhtml+xml"/>
    <item id="two" href="text/chapter-two.xhtml" media-type="application/xhtml+xml"/>
    <item id="cover-image" href="images/cover.png" media-type="image/png"/>
    ${options.nav === false ? "" : `<item id="nav" properties="nav" href="${relative(opf, nav)}" media-type="application/xhtml+xml"/>`}
    ${options.ncx === false ? "" : `<item id="ncx" href="${relative(opf, ncx)}" media-type="application/x-dtbncx+xml"/>`}
    </manifest><spine toc="ncx"><itemref idref="${config.coverSpineId}" linear="no"/><itemref idref="summary"/><itemref idref="one"/><itemref idref="two"/></spine></package>`
  );
  await fs.outputFile(
    chapter,
    xhtml(
      '<h1 id="start">Chapter one</h1><h2 id="first">Section α</h2><p>Keep <em>this</em> text &amp; its spacing.</p>'
    )
  );
  await fs.outputFile(chapterTwo, xhtml('<h1 id="start">Chapter two</h1><p>Résumé — café.</p>'));
  await fs.outputFile(cover, xhtml('<p id="cover">Book cover</p>'));
  await fs.outputFile(path.join(content, "images/cover.png"), Buffer.from([137, 80, 78, 71]));
  await fs.outputFile(
    summary,
    xhtml(`
    <p class="${config.summaryEntryClass}"><a href="${relative(summary, summary)}">Contents</a></p>
    <p class="${config.sectionClasses[0]}"><a href="${relative(summary, chapter)}#orphan">Unassigned section</a></p>
    <p class="decoration ${config.chapterClasses[0]}"><a href="${relative(summary, chapter)}#start">Chapter one</a></p>
    <p class="${config.sectionClasses[0]}"><a href="${relative(summary, chapter)}#first">Section α</a></p>
    <p class="${config.chapterClasses[1] ?? config.chapterClasses[0]}"><a href="${relative(summary, chapterTwo)}#start">Chapter two</a></p>
    <p id="keep">Unrelated text <em>must stay</em>.</p>`)
  );
  if (options.nav !== false)
    await fs.outputFile(
      nav,
      xhtml(`<nav epub:type="toc"><ol>
    <li id="chapter-one"><a href="${relative(nav, chapter)}">Chapter one</a></li>
    <li id="chapter-two"><a href="${relative(nav, chapterTwo)}">Chapter two</a></li>
    </ol></nav>`)
    );
  if (options.ncx !== false)
    await fs.outputFile(
      ncx,
      `<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/"><head><meta name="dtb:depth" content="1"/></head><navMap>
    <navPoint id="one" playOrder="8"><navLabel><text>Chapter one</text></navLabel><content src="${relative(ncx, chapter)}"/></navPoint>
    <navPoint id="two" playOrder="2"><navLabel><text>Chapter two</text></navLabel><content src="${relative(ncx, chapterTwo)}"/></navPoint>
    </navMap></ncx>`
    );
  return {
    root,
    content,
    opf,
    nav,
    ncx,
    summary,
    cover,
    chapter,
    chapterTwo,
    config,
    opts: { tempDir: root, lang: "en", authorConfig: config },
  };
}

async function readXml(file: string) {
  return cheerio.load(await fs.readFile(file, "utf8"), { xmlMode: true });
}

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(directories.splice(0).map((directory) => fs.remove(directory)));
});

describe("manual author summary", () => {
  const self = '<a href="chapter-2.xhtml">Contents</a>';
  it.each([
    ["standalone", `<p>${self}</p>`, ""],
    [
      "siblings",
      `<p>Keep ${self}<a href="other.xhtml">Other</a></p>`,
      '<p>Keep <a href="other.xhtml">Other</a></p>',
    ],
    [
      "fragment",
      '<p><a href="chapter-2.xhtml#note">Note</a></p>',
      '<p><a href="chapter-2.xhtml#note">Note</a></p>',
    ],
    ["body", self, ""],
    [
      "Pages heading",
      '<h1><span id="contents"/>Contents</h1><p><a href="chapter-2.xhtml#contents">Contents</a></p>',
      '<h1><span id="contents"/>Contents</h1>',
    ],
    [
      "different label",
      '<h1 id="top">Contents</h1><a href="chapter-2.xhtml#top">Back</a>',
      '<h1 id="top">Contents</h1><a href="chapter-2.xhtml#top">Back</a>',
    ],
    ["paragraph target", `<p id="target">${self}</p>`, '<p id="target"/>'],
    [
      "link target",
      '<p>Here<a id="target" href="chapter-2.xhtml">Contents</a>!</p>',
      '<p>Here<span id="target"/>!</p>',
    ],
  ])("preserves summary content and targets: %s", async (_, markup, expected) => {
    const book = await fixture();
    const rest = '<p id="note"><a href="cover.xhtml">Cover</a></p>';
    await fs.writeFile(book.summary, xhtml(markup + rest));
    await updateSummary(book.opts);
    const $ = await readXml(book.summary);
    expect($("body").html()).toBe(expected + rest);
  });

  it("removes its self-reference, inserts the localized cover once and retains reading links and text", async () => {
    const book = await fixture();
    await updateSummary({ ...book.opts, lang: "fr" });
    const first = await fs.readFile(book.summary, "utf8");
    const $ = await readXml(book.summary);
    expect(
      $("a")
        .map((_, a) => $(a).attr("href"))
        .get()
    ).toEqual([
      "text/chapter-one.xhtml#orphan",
      "cover.xhtml",
      "text/chapter-one.xhtml#start",
      "text/chapter-one.xhtml#first",
      "text/chapter-two.xhtml#start",
    ]);
    expect($("p.p6 > a").first().text()).toBe("Couverture");
    expect($("#keep").text()).toBe("Unrelated text must stay.");
    await updateSummary({ ...book.opts, lang: "fr" });
    expect(await fs.readFile(book.summary, "utf8")).toBe(first);
  });

  it("uses custom classes and owner-relative encoded cover paths", async () => {
    const book = await fixture({
      config: {
        summaryHref: "front/contents.xhtml",
        coverHref: "art/front cover.xhtml",
        summaryEntryClass: "chapter",
        chapterClasses: ["chapter"],
        sectionClasses: ["section"],
      },
    });
    await updateSummary(book.opts);
    const $ = await readXml(book.summary);
    expect($("p.chapter > a").first().attr("href")).toBe("../art/front%20cover.xhtml");
    expect($("p.chapter > a").first().text()).toBe("Cover");
    expect($("a[href='../text/chapter-one.xhtml#first']").text()).toBe("Section α");
    expect($("#keep em").text()).toBe("must stay");
  });

  it("recognizes a cover link with a fragment instead of duplicating it", async () => {
    const book = await fixture();
    await fs.outputFile(
      book.summary,
      xhtml(
        '<p class="p6"><a href="./cover.xhtml#cover">Existing cover</a></p><p class="p6"><a href="text/chapter-one.xhtml">Chapter one</a></p>'
      )
    );
    await updateSummary(book.opts);
    const $ = await readXml(book.summary);
    expect($("a").length).toBe(2);
    expect($("a").first().text()).toBe("Existing cover");
  });

  it("leaves missing summaries absent and reports missing entry classes without removing unrelated text", async () => {
    const book = await fixture();
    await fs.remove(book.summary);
    await updateSummary(book.opts);
    expect(await fs.pathExists(book.summary)).toBe(false);
    await fs.outputFile(book.summary, xhtml('<p id="keep">Keep this text.</p>'));
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await updateSummary(book.opts);
    expect(log).toHaveBeenCalledWith(expect.stringContaining("Could not find link paragraphs"));
    expect((await readXml(book.summary))("#keep").text()).toBe("Keep this text.");
  });
});

describe("cover navigation", () => {
  it.each([
    [
      "alternate namespace prefix",
      '<nav xmlns:ops="http://www.idpf.org/2007/ops" ops:type="toc">',
      true,
    ],
    ["space-separated type tokens", '<nav epub:type="toc landmarks">', true],
    ["accessibility role", '<nav role="doc-toc">', true],
    ["plain navigation", "<nav>", false],
    ["bare list", "", false],
  ])(
    "finds the TOC via %s without changing unrelated navigation",
    async (_, opening, hasLandmarks) => {
      const book = await fixture({ ncx: false });
      const landmarks =
        '<nav epub:type="landmarks"><ol id="landmarks"><li><a href="chapter-2.xhtml">Contents</a></li></ol></nav>';
      await fs.writeFile(
        book.nav,
        xhtml(
          `${hasLandmarks ? landmarks : ""}${opening}<ol id="toc"><li><a href="text/chapter-one.xhtml">Chapter one</a></li></ol>${opening ? "</nav>" : ""}`
        )
      );
      await updateToc(book.opts);
      const $ = await readXml(book.nav);
      expect(
        $("#toc > li > a")
          .map((_, a) => $(a).attr("href"))
          .get()
      ).toEqual(["cover.xhtml", "text/chapter-one.xhtml"]);
      if (hasLandmarks)
        expect(
          $("#landmarks > li > a")
            .map((_, a) => $(a).attr("href"))
            .get()
        ).toEqual(["chapter-2.xhtml"]);
    }
  );

  it.each([
    ["en", "Cover"],
    ["fr", "Couverture"],
  ])(
    "adds one %s cover to nested EPUB3 and NCX navigation, preserving chapter order",
    async (lang, label) => {
      const book = await fixture({
        nestedNavigation: true,
        config: {
          coverHref: "art/front cover.xhtml",
          coverSpineId: "front",
          coverNavClass: "front-link",
        },
      });
      await updateToc({ ...book.opts, lang });
      const $nav = await readXml(book.nav);
      expect(
        $nav("nav > ol > li > a")
          .map((_, a) => $nav(a).text())
          .get()
      ).toEqual([label, "Chapter one", "Chapter two"]);
      expect($nav("nav > ol > li").first().attr("class")).toBe("front-link");
      expect($nav("nav > ol > li > a").first().attr("href")).toBe("../art/front%20cover.xhtml");
      const $ncx = await readXml(book.ncx);
      expect($ncx("navMap > navPoint > content").first().attr("src")).toBe(
        "../art/front%20cover.xhtml"
      );
      expect($ncx("navMap > navPoint").first().attr("id")).toBe("navpoint-front");
      expect(
        $ncx("navPoint")
          .map((_, point) => $ncx(point).attr("playOrder"))
          .get()
      ).toEqual(["1", "2", "3"]);
      const snapshots = await Promise.all(
        [book.nav, book.ncx].map((file) => fs.readFile(file, "utf8"))
      );
      await updateToc({ ...book.opts, lang });
      expect(
        await Promise.all([book.nav, book.ncx].map((file) => fs.readFile(file, "utf8")))
      ).toEqual(snapshots);
    }
  );

  it.each([
    { nav: true, ncx: false },
    { nav: false, ncx: true },
  ])("supports navigation when only one format is declared: %o", async (formats) => {
    const book = await fixture(formats);
    await updateToc(book.opts);
    const $ = await readXml(formats.nav ? book.nav : book.ncx);
    expect(
      formats.nav
        ? $("nav > ol > li > a").first().text()
        : $("navMap > navPoint > navLabel > text").first().text()
    ).toBe("Cover");
  });

  it("does not create navigation when the manifest declares none", async () => {
    const book = await fixture({ nav: false, ncx: false });
    const opf = await fs.readFile(book.opf, "utf8");
    await updateToc(book.opts);
    expect(await fs.pathExists(book.nav)).toBe(false);
    expect(await fs.pathExists(book.ncx)).toBe(false);
    expect(await fs.readFile(book.opf, "utf8")).toBe(opf);
  });

  it("reports absent navigation containers and preserves the original documents", async () => {
    const book = await fixture();
    const nav = xhtml('<p id="keep">No TOC list.</p>');
    const ncx = "<ncx><head/><docTitle><text>No navMap.</text></docTitle></ncx>";
    await fs.writeFile(book.nav, nav);
    await fs.writeFile(book.ncx, ncx);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await updateToc(book.opts);
    expect(await fs.readFile(book.nav, "utf8")).toBe(nav);
    expect(await fs.readFile(book.ncx, "utf8")).toBe(ncx);
    expect(log).toHaveBeenCalledWith(expect.stringContaining("Could not find TOC list"));
    expect(log).toHaveBeenCalledWith(expect.stringContaining("Could not find navMap"));
  });
});

describe("chapter sections", () => {
  it("copies section links under their chapter in both formats, with sequential NCX order and stable retries", async () => {
    const book = await fixture({ config: { sectionNavClass: "subsection" } });
    await addSections(book.opts);
    const $nav = await readXml(book.nav);
    expect($nav("#chapter-one > ol > li > a").attr("href")).toBe("text/chapter-one.xhtml#first");
    expect($nav("#chapter-one > ol > li > a").text()).toBe("Section α");
    expect($nav("#chapter-one > ol > li").attr("class")).toBe("subsection");
    expect($nav("#chapter-two > ol").length).toBe(0);
    const $ncx = await readXml(book.ncx);
    expect($ncx('navPoint[id="one"] > navPoint > content').attr("src")).toBe(
      "text/chapter-one.xhtml#first"
    );
    expect(
      $ncx("navPoint")
        .map((_, point) => $ncx(point).attr("playOrder"))
        .get()
    ).toEqual(["1", "2", "3"]);
    expect($ncx('meta[name="dtb:depth"]').attr("content")).toBe("2");
    expect(
      $ncx("navPoint")
        .map((_, point) => $ncx(point).attr("id"))
        .get()
    ).toEqual(["one", "one-section-1", "two"]);
    const snapshots = await Promise.all(
      [book.nav, book.ncx].map((file) => fs.readFile(file, "utf8"))
    );
    await addSections(book.opts);
    expect(
      await Promise.all([book.nav, book.ncx].map((file) => fs.readFile(file, "utf8")))
    ).toEqual(snapshots);
  });

  it("resolves chapter and section targets relative to nested navigation documents", async () => {
    const book = await fixture({ nestedNavigation: true });
    const verify = await prepareAuthorTextCheck(
      book.root,
      book.config,
      "en",
      await collectEpubTextSnapshot(book.root)
    );
    await runStructureUpdates(book.opts);
    expect((await readXml(book.nav))("#chapter-one > ol a").attr("href")).toBe(
      "../text/chapter-one.xhtml#first"
    );
    expect((await readXml(book.ncx))("#one > navPoint > content").attr("src")).toBe(
      "../text/chapter-one.xhtml#first"
    );
    await verify();
  });

  async function snapshot(book: Awaited<ReturnType<typeof fixture>>) {
    return prepareAuthorTextCheck(
      book.root,
      book.config,
      "en",
      await collectEpubTextSnapshot(book.root)
    );
  }

  it.each([
    ["paragraph ID", '<p class="p6" id="q"><a href="chapter-2.xhtml">Sommaire</a></p>', "p#q"],
    ["link ID", '<p class="p6"><a id="q" href="chapter-2.xhtml">Sommaire</a></p>', "span#q"],
    [
      "sibling text",
      '<p class="p6"><a href="chapter-2.xhtml">Sommaire</a> Texte conservé</p>',
      null,
    ],
  ] as const)(
    "keeps the introduction out of both TOCs after preserving %s",
    async (_, row, target) => {
      const book = await fixture();
      await fs.writeFile(
        book.chapter,
        xhtml('<p id="s2">Avant-propos</p><h1>Chapitre</h1><p id="first">Section</p>')
      );
      await fs.writeFile(
        book.summary,
        xhtml(
          row +
            '<p class="p7"><a href="text/chapter-one.xhtml#s2">Avant-propos</a></p>' +
            '<p class="p6"><a href="text/chapter-one.xhtml">Chapitre</a></p>' +
            '<p class="p7"><a href="text/chapter-one.xhtml#first">Section</a></p>'
        )
      );
      const verify = await snapshot(book);
      await runStructureUpdates(book.opts);
      const page = await readXml(book.summary);
      expect(page('a[href="cover.xhtml"]')).toHaveLength(1);
      expect(page('a[href="text/chapter-one.xhtml#s2"]').text()).toBe("Avant-propos");
      if (target) expect(page(target)).toHaveLength(1);
      else expect(page("body").text()).toContain(" Texte conservé");
      const nav = await readXml(book.nav);
      const ncx = await readXml(book.ncx);
      expect.soft(nav('a[href="cover.xhtml"]').siblings("ol")).toHaveLength(0);
      expect.soft(ncx('content[src="cover.xhtml"]').siblings("navPoint")).toHaveLength(0);
      expect.soft(nav('a[href$="#s2"]')).toHaveLength(0);
      expect.soft(ncx('content[src$="#s2"]')).toHaveLength(0);
      expect(nav("#chapter-one > ol a").text()).toBe("Section");
      expect(ncx("#one > navPoint text").text()).toBe("Section");
      await verify();
    }
  );

  // Parent chain, destination and label of every TOC entry, in document order.
  async function tocStructure(book: Awaited<ReturnType<typeof fixture>>, ncx: boolean) {
    const $ = await readXml(ncx ? book.ncx : book.nav);
    return $(ncx ? "navPoint" : "nav a[href]")
      .toArray()
      .map((node) => {
        const entry = $(node);
        return ncx
          ? [
              entry.parents("navPoint").length,
              entry.children("content").attr("src"),
              entry.children("navLabel").text().trim(),
            ]
          : [entry.parents("li").length, entry.attr("href"), entry.text().trim()];
      });
  }

  it.each(
    [
      ["paragraph ID", '<p class="p6" id="q"><a href="chapter-2.xhtml">Sommaire</a></p>'],
      ["link ID", '<p class="p6"><a id="q" href="chapter-2.xhtml">Sommaire</a></p>'],
      ["sibling text", '<p class="p6"><a href="chapter-2.xhtml">Sommaire</a> Texte</p>'],
    ].flatMap(([name, row]) => [
      [name, "with", row, true],
      [name, "without", row, false],
    ]) as [string, string, string, boolean][]
  )(
    "gives the same TOC when the author workflow runs again after preserving %s, %s NCX",
    async (_, __, row, withNcx) => {
      const book = await fixture({ ncx: withNcx });
      await fs.writeFile(
        book.chapter,
        xhtml('<p id="s2">Avant-propos</p><h1>Chapitre</h1><p id="first">Section</p>')
      );
      await fs.writeFile(
        book.summary,
        xhtml(
          row +
            '<p class="p7"><a href="text/chapter-one.xhtml#s2">Avant-propos</a></p>' +
            '<p class="p6"><a href="text/chapter-one.xhtml">Chapitre</a></p>' +
            '<p class="p7"><a href="text/chapter-one.xhtml#first">Section</a></p>'
        )
      );
      const structures = async () =>
        Promise.all([tocStructure(book, false), ...(withNcx ? [tocStructure(book, true)] : [])]);
      const firstCheck = await snapshot(book);
      await runStructureUpdates(book.opts);
      await firstCheck();
      const first = await structures();
      const secondCheck = await snapshot(book);
      await runStructureUpdates(book.opts);
      await secondCheck();
      expect(await structures()).toEqual(first);
      expect((await readXml(book.nav))('a[href="cover.xhtml"]')).toHaveLength(1);
      expect((await readXml(book.nav))('a[href$="#s2"]')).toHaveLength(0);
    }
  );

  it.each([true, false])(
    "finds chapters that already have sections in their document on a second run (NCX: %s)",
    async (withNcx) => {
      const book = await fixture({ ncx: withNcx });
      // Navigation titles differ from the summary, so only the document can match.
      for (const file of withNcx ? [book.nav, book.ncx] : [book.nav])
        await fs.writeFile(
          file,
          (await fs.readFile(file, "utf8")).replaceAll("Chapter one", "1. Chapter one")
        );
      const first = await snapshot(book);
      await runStructureUpdates(book.opts);
      await first();
      const structures = async () =>
        Promise.all([tocStructure(book, false), ...(withNcx ? [tocStructure(book, true)] : [])]);
      const before = await structures();
      const second = await snapshot(book);
      const log = vi.spyOn(console, "log");
      await runStructureUpdates(book.opts);
      await second();
      expect(log).not.toHaveBeenCalledWith(expect.stringContaining("Could not find chapter"));
      expect(await structures()).toEqual(before);
    }
  );

  it("nests only destinations inside the cover document under an original cover entry", async () => {
    const book = await fixture();
    await fs.writeFile(book.cover, xhtml('<p id="c2">Dédicace</p>'));
    await fs.writeFile(
      book.chapter,
      xhtml('<p id="s2">Avant-propos</p><h1>Chapitre</h1><p id="first">Section</p>')
    );
    // A different relative spelling of the cover document must still match.
    await fs.writeFile(
      book.summary,
      xhtml(
        '<p class="p6"><a href="cover.xhtml">Couverture</a></p>' +
          '<p class="p7"><a href="text/chapter-one.xhtml#s2">Avant-propos</a></p>' +
          '<p class="p7"><a href="../OPS/cover.xhtml#c2">Dédicace</a></p>' +
          '<p class="p6"><a href="text/chapter-one.xhtml">Chapitre</a></p>' +
          '<p class="p7"><a href="text/chapter-one.xhtml#first">Section</a></p>'
      )
    );
    const verify = await snapshot(book);
    await runStructureUpdates(book.opts);
    await verify();
    const nav = await readXml(book.nav);
    const ncx = await readXml(book.ncx);
    const coverItem = nav('a[href="cover.xhtml"]').parent("li");
    expect(
      coverItem
        .find("ol a")
        .map((_, link) => nav(link).text())
        .get()
    ).toEqual(["Dédicace"]);
    expect(
      ncx('content[src="cover.xhtml"]')
        .siblings("navPoint")
        .map((_, point) => ncx(point).find("text").text())
        .get()
    ).toEqual(["Dédicace"]);
    expect(nav('a[href$="#s2"]')).toHaveLength(0);
    expect(ncx('content[src$="#s2"]')).toHaveLength(0);

    // The independent check applies the same rule.
    coverItem
      .children("ol")
      .append('<li><a href="text/chapter-one.xhtml#s2">Avant-propos</a></li>');
    await fs.writeFile(book.nav, nav.xml());
    await expect(verify()).rejects.toThrow(/unexpected.*section/i);
  });

  async function coverWithDedication({ ncx = true, existingNav = false } = {}) {
    const book = await fixture({ ncx });
    await fs.writeFile(book.cover, xhtml('<p id="c2">Dédicace</p>'));
    await fs.writeFile(
      book.summary,
      xhtml(
        '<p class="p6"><a href="cover.xhtml">Couverture</a></p>' +
          '<p class="p7"><a href="cover.xhtml#c2">Dédicace</a></p>' +
          '<p class="p6"><a href="text/chapter-one.xhtml">Chapter one</a></p>' +
          '<p class="p7"><a href="text/chapter-one.xhtml#first">Section α</a></p>'
      )
    );
    if (existingNav) {
      const nav = await readXml(book.nav);
      nav("nav > ol").prepend('<li><a href="cover.xhtml">Couverture</a></li>');
      await fs.writeFile(book.nav, nav.xml());
    }
    const verify = await prepareAuthorTextCheck(
      book.root,
      book.config,
      "fr",
      await collectEpubTextSnapshot(book.root)
    );
    await runStructureUpdates({ ...book.opts, lang: "fr" });
    return { book, verify };
  }

  it.each([
    { ncx: true, existingNav: false },
    { ncx: true, existingNav: true },
    { ncx: false, existingNav: false },
  ])("accepts the exact sections under a generated cover (%o)", async (options) => {
    const { book, verify } = await coverWithDedication(options);
    const nav = await readXml(book.nav);
    expect(
      nav('a[href="cover.xhtml"]').siblings("ol").find('a[href="cover.xhtml#c2"]').text()
    ).toBe("Dédicace");
    if (options.ncx) {
      const ncx = await readXml(book.ncx);
      expect(
        ncx('content[src="cover.xhtml"]').siblings("navPoint").children("content").attr("src")
      ).toBe("cover.xhtml#c2");
    }
    await verify();
  });

  describe.each(["nav", "ncx"] as const)("generated cover in %s", (format) => {
    it.each(["missing", "misplaced", "duplicate"] as const)(
      "rejects a %s dedication",
      async (problem) => {
        const { book, verify } = await coverWithDedication();
        const file = book[format];
        const $ = await readXml(file);
        const dedication =
          format === "nav"
            ? $('a[href="cover.xhtml#c2"]').parent("li")
            : $('content[src="cover.xhtml#c2"]').parent("navPoint");
        expect(dedication).toHaveLength(1);
        if (problem === "missing") dedication.remove();
        else if (problem === "duplicate") dedication.after(dedication.clone());
        else if (format === "nav") $("#chapter-two").append($("<ol/>").append(dedication));
        else $("#two").append(dedication);
        await fs.writeFile(file, $.xml());
        await expect(verify()).rejects.toThrow(
          problem === "missing" ? /missing.*section/i : /unexpected.*section/i
        );
      }
    );
  });

  it.each(["nav", "ncx"] as const)(
    "rejects a section moved under another chapter in %s",
    async (format) => {
      const book = await fixture();
      const verify = await snapshot(book);
      await runStructureUpdates(book.opts);
      const $ = await readXml(book[format]);
      if (format === "nav") $("#chapter-two").append($("#chapter-one > ol"));
      else $("#two").append($("#one > navPoint"));
      await fs.writeFile(book[format], $.xml());
      await expect(verify()).rejects.toThrow(/section/i);
    }
  );

  it.each(["nav", "ncx"] as const)("rejects an omitted section in %s", async (format) => {
    const book = await fixture();
    const verify = await snapshot(book);
    await runStructureUpdates(book.opts);
    const $ = await readXml(book[format]);
    $(format === "nav" ? "#chapter-one > ol" : "#one > navPoint").remove();
    await fs.writeFile(book[format], $.xml());
    await expect(verify()).rejects.toThrow(/missing.*section/i);
  });

  it("accepts a missing chapter with the existing non-strict warning", async () => {
    const book = await fixture();
    for (const file of [book.nav, book.ncx])
      await fs.writeFile(
        file,
        (await fs.readFile(file, "utf8"))
          .replace("chapter-one.xhtml", "other.xhtml")
          .replace("Chapter one", "Different")
      );
    const verify = await snapshot(book);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await runStructureUpdates(book.opts);
    expect(log).toHaveBeenCalledWith(expect.stringContaining("Could not find chapter"));
    await verify();
  });

  it("distinguishes an inserted section from an identical following entry", async () => {
    const book = await fixture();
    for (const file of [book.nav, book.ncx])
      await fs.writeFile(
        file,
        (await fs.readFile(file, "utf8"))
          .replace("chapter-two.xhtml", "chapter-one.xhtml#first")
          .replace("Chapter two", "Section α")
      );
    const verify = await snapshot(book);
    await runStructureUpdates(book.opts);
    await verify();
  });

  it("keeps pre-existing subsections even when they differ from the manual summary", async () => {
    const book = await fixture();
    await addSections(book.opts);
    for (const file of [book.nav, book.ncx])
      await fs.writeFile(
        file,
        (await fs.readFile(file, "utf8")).replace("Section α", "Existing title")
      );
    const verify = await snapshot(book);
    await runStructureUpdates(book.opts);
    await verify();
  });

  it("does not guess between two identical fallback titles", async () => {
    const book = await fixture();
    for (const file of [book.nav, book.ncx])
      await fs.writeFile(
        file,
        (await fs.readFile(file, "utf8"))
          .replace("chapter-one.xhtml", "other.xhtml")
          .replace("Chapter two", "Chapter one")
      );
    const verify = await snapshot(book);
    await runStructureUpdates(book.opts);
    await verify();
    expect((await readXml(book.nav))("li > ol")).toHaveLength(0);
    expect((await readXml(book.ncx))("navPoint > navPoint")).toHaveLength(0);
  });

  it("uses the chapter file even when a different entry has the exact title", async () => {
    const book = await fixture();
    for (const file of [book.nav, book.ncx])
      await fs.writeFile(
        file,
        (await fs.readFile(file, "utf8"))
          .replace("Chapter one", "Different")
          .replace("Chapter two", "Chapter one")
          .replace('chapter-one.xhtml"', 'chapter-one.xhtml#t"')
      );
    const verify = await snapshot(book);
    await runStructureUpdates(book.opts);
    await verify();
    expect((await readXml(book.nav))("#chapter-one > ol a").text()).toBe("Section α");
    expect((await readXml(book.ncx))("#one > navPoint text").text()).toBe("Section α");
  });

  it("uses an exact title fallback, never a prefix", async () => {
    const book = await fixture();
    for (const file of [book.nav, book.ncx])
      await fs.writeFile(
        file,
        (await fs.readFile(file, "utf8"))
          .replace("chapter-one.xhtml", "other.xhtml")
          .replace("Chapter two", "Chapter one extra")
      );
    const verify = await snapshot(book);
    await runStructureUpdates(book.opts);
    await verify();
    expect((await readXml(book.nav))("li > ol a").text()).toBe("Section α");
    expect((await readXml(book.ncx))("navPoint > navPoint text").text()).toBe("Section α");
  });

  it("assigns each section once across 11 fragment-linked chapters in both TOCs", async () => {
    const book = await fixture();
    const numbers = Array.from({ length: 11 }, (_, i) => i + 1);
    const target = (n: number) => `chapter-${n + 2}.xhtml`;
    await fs.writeFile(
      book.summary,
      xhtml(
        numbers
          .map(
            (n) =>
              `<p class="p6"><a href="${target(n)}#start">Chapitre ${n}</a></p>` +
              ([1, 10].includes(n)
                ? `<p class="p7"><a href="${target(n)}#s">Section ${n}</a></p>`
                : "")
          )
          .join("")
      )
    );
    await fs.writeFile(
      book.nav,
      xhtml(
        '<nav epub:type="toc"><ol>' +
          numbers
            .map((n) => `<li id="c${n}"><a href="${target(n)}#t">Chapitre ${n}</a></li>`)
            .join("") +
          "</ol></nav>"
      )
    );
    await fs.writeFile(
      book.ncx,
      "<ncx><head/><navMap>" +
        numbers
          .map(
            (n) =>
              `<navPoint id="c${n}"><navLabel><text>Chapitre ${n}</text></navLabel><content src="${target(n)}#t"/></navPoint>`
          )
          .join("") +
        "</navMap></ncx>"
    );
    const verify = await prepareAuthorTextCheck(
      book.root,
      book.config,
      "en",
      await collectEpubTextSnapshot(book.root)
    );
    await runStructureUpdates(book.opts);
    const nav = await readXml(book.nav),
      ncx = await readXml(book.ncx);
    for (const n of numbers) {
      const expected = [1, 10].includes(n) ? [`${target(n)}#s`] : [];
      expect
        .soft(
          nav(`#c${n} > ol > li > a`)
            .map((_, el) => nav(el).attr("href"))
            .get()
        )
        .toEqual(expected);
      expect
        .soft(
          ncx(`#c${n} > navPoint > content`)
            .map((_, el) => ncx(el).attr("src"))
            .get()
        )
        .toEqual(expected);
    }
    await verify();
  });

  it("keeps literal section markup as text and removes only unanchored empty paragraphs", async () => {
    const book = await fixture();
    const summary = (await fs.readFile(book.summary, "utf8"))
      .replace("Section α", "&lt;b&gt; &amp; text")
      .replace(
        '<p class="p6"><a href="chapter-2.xhtml">Contents</a></p>',
        '<p class="empty">\n <a href="chapter-2.xhtml">Contents</a> \n</p><p id="anchor"> <a href="chapter-2.xhtml">Contents</a> </p>'
      );
    await fs.writeFile(book.summary, summary);
    const verify = await prepareAuthorTextCheck(
      book.root,
      book.config,
      "en",
      await collectEpubTextSnapshot(book.root)
    );
    await runStructureUpdates(book.opts);
    const page = await readXml(book.summary);
    expect.soft(page("p.empty")).toHaveLength(0);
    expect(page("#anchor")).toHaveLength(1);
    expect.soft((await readXml(book.nav))("#chapter-one > ol a").text()).toBe("<b> & text");
    expect.soft((await readXml(book.ncx))("#one > navPoint text").text()).toBe("<b> & text");
    await verify();
  });

  it("can locate existing chapter entries when their href includes a fragment", async () => {
    const book = await fixture();
    for (const file of [book.nav, book.ncx])
      await fs.writeFile(
        file,
        (await fs.readFile(file, "utf8")).replaceAll(
          'chapter-one.xhtml"',
          'chapter-one.xhtml#start"'
        )
      );
    await addSections(book.opts);
    expect((await readXml(book.nav))("#chapter-one > ol > li > a").text()).toBe("Section α");
    expect((await readXml(book.ncx))('navPoint[id="one"] > navPoint > content').attr("src")).toBe(
      "text/chapter-one.xhtml#first"
    );
  });

  it.each(["missing summary", "no chapters", "no sections", "no navigation"])(
    "leaves navigation unchanged with %s",
    async (condition) => {
      const book = await fixture(condition === "no navigation" ? { nav: false, ncx: false } : {});
      if (condition === "missing summary") await fs.remove(book.summary);
      if (condition === "no chapters")
        await fs.writeFile(
          book.summary,
          xhtml('<p><a href="text/chapter-one.xhtml">Unclassified entry</a></p>')
        );
      if (condition === "no sections")
        await fs.writeFile(
          book.summary,
          xhtml('<p class="p6"><a href="text/chapter-one.xhtml">Chapter one</a></p>')
        );
      const before = await Promise.all(
        [book.nav, book.ncx].map((file) =>
          fs.pathExists(file).then((exists) => (exists ? fs.readFile(file, "utf8") : undefined))
        )
      );
      await addSections(book.opts);
      const after = await Promise.all(
        [book.nav, book.ncx].map((file) =>
          fs.pathExists(file).then((exists) => (exists ? fs.readFile(file, "utf8") : undefined))
        )
      );
      expect(after).toEqual(before);
    }
  );
});

describe("cover image manifest property", () => {
  it("marks the cover image while preserving the rest of the manifest and spine", async () => {
    const book = await fixture();
    await addCoverProperty(book.opts);
    const $ = await readXml(book.opf);
    expect($('item[id="cover-image"]').attr("properties")).toBe("cover-image");
    expect($('item[id="nav"]').attr("properties")).toBe("nav");
    expect($("manifest item").length).toBe(7);
    expect(
      $("spine itemref")
        .map((_, item) => $(item).attr("idref"))
        .get()
    ).toEqual(["cover", "summary", "one", "two"]);
    const first = await fs.readFile(book.opf, "utf8");
    await addCoverProperty(book.opts);
    expect(await fs.readFile(book.opf, "utf8")).toBe(first);
  });

  it("warns and preserves the OPF when the expected cover image is absent", async () => {
    const book = await fixture();
    const original = (await fs.readFile(book.opf, "utf8")).replace(
      'id="cover-image"',
      'id="other-image"'
    );
    await fs.writeFile(book.opf, original);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await addCoverProperty(book.opts);
    expect(await fs.readFile(book.opf, "utf8")).toBe(original);
    expect(log).toHaveBeenCalledWith(expect.stringContaining("Could not find cover-image item"));
  });
});

describe("complete author structure workflow", () => {
  it.each([
    ["summary", "Unrelated text"],
    ["nav", "Chapter one"],
    ["ncx", "Chapter two"],
    ["chapter", "Keep"],
  ] as const)(
    "rejects unexpected loss in %s even alongside authorized additions",
    async (document, needle) => {
      const book = await fixture();
      const verify = await prepareAuthorTextCheck(
        book.root,
        book.config,
        "en",
        await collectEpubTextSnapshot(book.root)
      );
      await runStructureUpdates(book.opts);
      const file = book[document];
      await fs.writeFile(file, (await fs.readFile(file, "utf8")).replace(needle, ""));
      await expect(verify()).rejects.toThrow(/text/i);
    }
  );

  it("updates the cover, summary and both TOCs without changing chapter bytes or reading order", async () => {
    const book = await fixture();
    const verify = await prepareAuthorTextCheck(
      book.root,
      book.config,
      "en",
      await collectEpubTextSnapshot(book.root)
    );
    const protectedFiles = [
      book.chapter,
      book.chapterTwo,
      book.cover,
      path.join(book.content, "images/cover.png"),
    ];
    const originals = await Promise.all(protectedFiles.map((file) => fs.readFile(file)));
    await runStructureUpdates(book.opts);
    await verify();
    const $opf = await readXml(book.opf);
    expect($opf('itemref[idref="cover"]').attr("linear")).toBe("yes");
    expect(
      $opf("spine itemref")
        .map((_, item) => $opf(item).attr("idref"))
        .get()
    ).toEqual(["cover", "summary", "one", "two"]);
    const $nav = await readXml(book.nav);
    expect(
      $nav("nav > ol > li > a")
        .map((_, a) => $nav(a).attr("href"))
        .get()
    ).toEqual(["cover.xhtml", "text/chapter-one.xhtml", "text/chapter-two.xhtml"]);
    expect($nav("#chapter-one > ol > li > a").attr("href")).toBe("text/chapter-one.xhtml#first");
    expect((await readXml(book.summary))("p.p6 > a").first().text()).toBe("Cover");
    const $ncx = await readXml(book.ncx);
    expect(
      $ncx("navPoint")
        .map((_, point) => $ncx(point).attr("playOrder"))
        .get()
    ).toEqual(["1", "2", "3", "4"]);
    expect($ncx('meta[name="dtb:depth"]').attr("content")).toBe("2");
    const changed = [book.opf, book.summary, book.nav, book.ncx];
    const first = await Promise.all(changed.map((file) => fs.readFile(file, "utf8")));
    await runStructureUpdates(book.opts);
    expect(await Promise.all(changed.map((file) => fs.readFile(file, "utf8")))).toEqual(first);
    expect(await Promise.all(protectedFiles.map((file) => fs.readFile(file)))).toEqual(originals);
  });
});
