import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import * as cheerio from "cheerio";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findUnusedImages } from "./unused-images.js";

describe("unused image detection", () => {
  let root: string;
  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "unused-images-"));
  });
  afterEach(() => fs.rm(root, { recursive: true, force: true }));

  /** Writes the files, declares the images and returns the names reported as unused. */
  async function unused(
    images: string[],
    files: Record<string, string | Buffer>,
    opf: { items?: string; rest?: string; attributes?: Record<string, string> } = {}
  ): Promise<string[] | null> {
    const items = images.map(
      (name, index) =>
        `<item id="i${index}" href="images/${encodeURIComponent(name)}" media-type="image/png" ${opf.attributes?.[name] ?? ""}/>`
    );
    const source = `<package><manifest>${items.join("")}${opf.items ?? ""}</manifest>${opf.rest ?? ""}</package>`;
    for (const [name, content] of Object.entries({ "content.opf": source, ...files })) {
      const file = path.join(root, "OPS", name);
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, content);
    }
    const paths = images.map((name) => path.join(root, "OPS/images", name));
    const found = await findUnusedImages(
      root,
      path.join(root, "OPS/content.opf"),
      cheerio.load(source, { xmlMode: true }),
      new Set(paths)
    );
    return found && [...found].map((file) => path.basename(file)).sort();
  }

  it("reports only images that no file mentions", async () => {
    expect(
      await unused(["a.png", "b.png", "c.png", "d.png", "old.png"], {
        "text/one.xhtml": '<img src="../images/a.png?v=1"/><img srcset="../images/B.PNG 2x"/>',
        "style.css": "p { background: url('images/c.png') }",
        "images/figure.svg": '<svg><image href="d.png"/></svg>',
      })
    ).toEqual(["old.png"]);
  });

  it("recognizes encoded, escaped and decomposed names, and UTF-16 documents", async () => {
    const names = ["été 1.png", "r&d.png", "x+y.png", "wide.png", "old.png"];
    expect(
      await unused(names, {
        "one.xhtml": `<img src="images/${encodeURIComponent("été 1.png".normalize("NFD"))}"/>`,
        "two.xhtml": '<img src="images/r&amp;d.png"/><img src="images/x&#43;y.png"/>',
        "three.xhtml": Buffer.from('\ufeff<img src="images/wide.png"/>', "utf16le"),
      })
    ).toEqual(["old.png"]);
  });

  it("keeps images used by the package itself", async () => {
    const names = ["cover3.png", "cover2.png", "page.png", "fallback.png", "guide.png", "old.png"];
    expect(
      await unused(
        names,
        { "one.xhtml": "<p>Text</p>" },
        {
          attributes: { "cover3.png": 'properties="cover-image"', "old.png": 'fallback="i3"' },
          rest: '<metadata><meta name="cover" content="i1"/><link href="https://example.com/x.png"/></metadata><spine><itemref idref="i2"/></spine><guide><reference href="images/guide.png"/></guide>',
        }
      )
    ).toEqual(["old.png"]);
  });

  it("does not decide when scripts could build image names", async () => {
    const script = '<script>show("ol" + "d.png")</script>';
    expect(await unused(["old.png"], { "one.xhtml": script })).toBeNull();
    expect(
      await unused(["old.png"], { "one.xhtml": '<img src="images/old.png"/>' + script })
    ).toEqual([]);
    expect(
      await unused(
        ["old.png"],
        { "one.xhtml": "<p/>", "code.data": "x" },
        { items: '<item id="s" href="code.data" media-type="application/javascript"/>' }
      )
    ).toBeNull();
  });

  it("does not count an SVG that only names itself", async () => {
    expect(
      await unused(["logo.svg"], {
        "images/logo.svg": '<svg docname="logo.svg"/>',
        "a.xhtml": "<p/>",
      })
    ).toEqual(["logo.svg"]);
  });
});
