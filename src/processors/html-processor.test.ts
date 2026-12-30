import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "fs-extra";
import path from "node:path";
import os from "node:os";
import { Script, runInNewContext } from "node:vm";
import * as cheerio from "cheerio";
import { minifyHTML, processHTML } from "./html-processor.js";
import * as structure from "../utils/xhtml-structure.js";

vi.mock("../utils/xhtml-structure.js", { spy: true });

const sampleHTML = `<!DOCTYPE html>
<html>
  <head>
    <title>Test</title>
    <style>  body { color: red; }  </style>
  </head>
  <body>
    <h1>  Hello   World!  </h1>
    <!-- comment -->
  </body>
</html>`;

const expectedMinified = `<!DOCTYPE html><html><head><title>Test</title><style>body{color:red}</style></head><body><h1>Hello World!</h1></body></html>`;

const tempDir = path.join(os.tmpdir(), "epub-optimizer-test");
const tempFile = path.join(tempDir, "test.html");

describe("minifyHTML", () => {
  beforeEach(async () => {
    await fs.ensureDir(tempDir);
    await fs.writeFile(tempFile, sampleHTML);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.remove(tempDir);
  });

  it("minifies HTML file as expected", async () => {
    await minifyHTML(tempFile);
    const result = await fs.readFile(tempFile, "utf8");
    // Remove whitespace for comparison
    expect(result.replace(/\s+/g, "")).toBe(expectedMinified.replace(/\s+/g, ""));
  });

  it("preserves text whitespace whose rendering is controlled by external CSS", async () => {
    const poem = "First line\n    Second line";
    await fs.writeFile(
      tempFile,
      `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Poem</title><link rel="stylesheet" href="book.css"/></head><body><p class="poem">${poem}</p></body></html>`
    );
    await fs.writeFile(path.join(tempDir, "book.css"), ".poem { white-space: pre-wrap; }");
    await minifyHTML(tempFile);
    expect(await fs.readFile(tempFile, "utf8")).toContain(`<p class="poem">${poem}</p>`);
  });

  it("preserves attribute values and script strings in valid XHTML", async () => {
    await fs.writeFile(
      tempFile,
      `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>t</title></head><body><img src="x.jpg" alt="a > b"/><script><![CDATA[window.marker = "<br>";]]></script></body></html>`
    );
    await minifyHTML(tempFile);
    const $ = cheerio.load(await fs.readFile(tempFile, "utf8"), { xmlMode: true });
    expect($("img").attr("alt")).toBe("a > b");
    expect($("script").text()).toContain('"<br>"');
  });

  const xhtml = (body: string, head = "") =>
    `<?xml version="1.0" encoding="UTF-8"?>\n<html xmlns="http://www.w3.org/1999/xhtml"><head><title>t</title>${head}</head><body>${body}</body></html>`;
  const minifyXhtml = async (body: string, head = "") => {
    const file = path.join(tempDir, "test.xhtml");
    await fs.writeFile(file, xhtml(body, head));
    await minifyHTML(file);
    const output = await fs.readFile(file, "utf8");
    return { output, $: cheerio.load(output, { xmlMode: true }) };
  };

  // An HTML parser would move or close some of these elements.
  it.each([
    '<p>A<meta itemprop="name" content="B"/>C</p>',
    "<table><col/><tr><td>A</td></tr></table>",
    "<p>A<ruby>B<rt>C<col/>D</rt></ruby></p>",
    "<p>A<span>B<div>C</div></span><p>D</p></p>",
    '<a href="a.xhtml">A<a href="b.xhtml">B</a></a>',
  ])("only removes the comments of XHTML that HTML rules would restructure: %s", async (body) => {
    const { output } = await minifyXhtml(`${body}<!-- a > b -->`, "<!-- remove me -->");
    expect(output).toBe(xhtml(body));
  });

  it("keeps the original XHTML if minification ever changes its structure", async () => {
    const original = xhtml("<p>A</p><!-- also kept -->");
    const file = path.join(tempDir, "structure.xhtml");
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    vi.mocked(structure.xhtmlStructure).mockReturnValueOnce("another structure");
    await fs.writeFile(file, original);
    await minifyHTML(file);
    expect(await fs.readFile(file, "utf8")).toBe(original);
    expect(log).toHaveBeenCalledWith(expect.stringContaining("changed document structure"));
  });

  it("removes comments everywhere except in code, and keeps the important ones", async () => {
    const kept =
      "<!--! License --><!--[if IE]><p>x</p><![endif]--><style><!-- p{} --></style><script><!-- a --></script>";
    const file = path.join(tempDir, "comments.xhtml");
    await fs.writeFile(file, `<!-- first -->${xhtml(`<p>A<!-- b -->B</p>${kept}`)}<!-- last -->`);
    await minifyHTML(file);
    expect(await fs.readFile(file, "utf8")).toBe(xhtml(`<p>AB</p>${kept}`));
  });

  it("keeps the code of drawings, prefixed or in a CDATA section", async () => {
    const drawings = [
      '<svg xmlns="http://www.w3.org/2000/svg"><style><![CDATA[a > b { fill: url("x&y"); }]]></style></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><script><![CDATA[if (a < b && c) d();]]></script></svg>',
      '<s:svg xmlns:s="http://www.w3.org/2000/svg"><s:style><![CDATA[a > b {}]]></s:style></s:svg>',
    ].join("");
    expect((await minifyXhtml(drawings)).output).toBe(xhtml(drawings));
  });

  it("changes only the values that carry styles, scripts or classes", async () => {
    const { output } = await minifyXhtml(
      `<p class=" a  b " title="  c  d " style=" color: red; " onclick=" go( 'e' ) ; ">x</p>`,
      '<link rel="stylesheet" href="a.css" media="screen and (min-width: 9px)"/>'
    );
    expect(output).toBe(
      xhtml(
        `<p class="a b" title="  c  d " style="color:red" onclick="go('e');">x</p>`,
        '<link rel="stylesheet" href="a.css" media="screen and (min-width:9px)"/>'
      )
    );
  });

  it("keeps scripts that are not JavaScript, and code that would not get smaller", async () => {
    const code = [
      '<script type="application/json">{ "a" : 1 }</script>',
      '<script type="text/template">a  b</script>',
      "<script>go(1)</script>",
      "<script>not ( valid</script>",
    ].join("");
    expect((await minifyXhtml(code)).output).toBe(xhtml(code));
  });

  it("does not let the code of an HTML page end its element early", async () => {
    const style = 'p::before { content: "\\3c/style>\\3cimg src=x>"; }';
    const script = 'var a = "\\x3c/script>" ; go( a ) ;';
    await fs.writeFile(
      tempFile,
      `<!DOCTYPE html><html><head><title>t</title><style>${style}</style></head><body><p onclick="go( 1 ) ; ">x</p><script>${script}</script></body></html>`
    );
    await minifyHTML(tempFile);
    const output = await fs.readFile(tempFile, "utf8");
    const $ = cheerio.load(output);
    expect($("img")).toHaveLength(0);
    expect($("p").attr("onclick")).toBe("go(1);");
    expect(output.match(/<\/style>/g)).toHaveLength(1);
    expect(output.match(/<\/script>/g)).toHaveLength(1);
  });

  it("still minifies ordinary XHTML with a stable tree", async () => {
    const { output, $ } = await minifyXhtml(
      '<p id="paragraph">A <em>B</em> C</p><!-- remove me -->',
      "<style>p { color: red; }</style>"
    );
    expect(output).not.toContain("remove me");
    expect($("style").text()).toBe("p{color:red}");
    expect($("p").html()).toBe("A <em>B</em> C");
  });

  it("recognizes uppercase XHTML extensions without relying on early namespace markers", async () => {
    const file = path.join(tempDir, "page.XHTML");
    const original = `<!--${" ".repeat(2100)}--><html xmlns='http://www.w3.org/1999/xhtml'><head><title>t</title></head><body><span/>after</body></html>`;
    await fs.writeFile(file, original);
    await minifyHTML(file);
    const output = await fs.readFile(file, "utf8");
    const $ = cheerio.load(output, { xmlMode: true });
    expect($("span").text()).toBe("");
    expect($("body").text()).toBe("after");
  });

  it("discovers XHTML with atypical filenames from the OPF media type", async () => {
    await fs.ensureDir(path.join(tempDir, "META-INF"));
    await fs.ensureDir(path.join(tempDir, "OPS", "Text"));
    await fs.writeFile(
      path.join(tempDir, "META-INF", "container.xml"),
      '<container><rootfiles><rootfile full-path="OPS/book.opf"/></rootfiles></container>'
    );
    await fs.writeFile(
      path.join(tempDir, "OPS", "book.opf"),
      '<package><manifest><item id="page" href="Text/page.content" media-type="application/xhtml+xml"/></manifest></package>'
    );
    const file = path.join(tempDir, "OPS", "Text", "page.content");
    const original = `<!--${" ".repeat(2100)}--><html xmlns='http://www.w3.org/1999/xhtml'><head><title>t</title></head><body><span/>after<!-- remove me --></body></html>`;
    await fs.writeFile(file, original);
    await processHTML(tempDir);
    const output = await fs.readFile(file, "utf8");
    const $ = cheerio.load(output, { xmlMode: true });
    expect(output).not.toContain("remove me");
    expect($("span").text()).toBe("");
    expect($("body").text()).toBe("after");
  });

  it("preserves child selectors and quoted CSS strings in XHTML stylesheets", async () => {
    const { output, $ } = await minifyXhtml(
      "<ul><li>été</li></ul>",
      '<style>ul > li { font-family: "Georgia"; } li::before { content: "bonjour"; }</style>'
    );
    expect($("style").text()).toContain("ul>li{");
    expect($("style").text()).toMatch(/font-family:(?:"Georgia"|Georgia)/);
    expect($("style").text()).toContain('content:"bonjour"');
    expect(output).not.toContain("&quot");
  });

  it.each([
    ".a { color: red; .b { color: blue; } }",
    "@layer base, theme; h1 { text-align: center; }",
    "@layer base { p { margin: 0; } }\n@layer base, theme;",
    "p { color: red; broken }",
  ])("keeps unsupported inline CSS instead of dropping rules: %s", async (css) => {
    const { $ } = await minifyXhtml('<p class="a">x</p>', `<style>${css}</style>`);
    expect($("style").text()).toBe(css);
  });

  it("preserves escaped quotes and ampersands in style attributes", async () => {
    const style = 'font-family: "Georgia"; --label: "a & b"; color: red;';
    const { $ } = await minifyXhtml(
      '<p style="font-family: &quot;Georgia&quot;; --label: &quot;a &amp; b&quot;; color: red;">x</p>'
    );
    expect($("p").attr("style")).toBe(style);
  });

  it("minifies plain style attributes without adding a stylesheet wrapper", async () => {
    const { $ } = await minifyXhtml('<p style="color: red; margin: 0px 0px;">x</p>');
    expect($("p").attr("style")).toBe("color:red;margin:0 0");
  });

  it("minifies media attributes without changing their query or stylesheet", async () => {
    const { $ } = await minifyXhtml(
      "<p>x</p>",
      '<style media="screen and (max-width: 600px)">p { color: red; }</style>'
    );
    expect($("style").attr("media")).toBe("screen and (max-width:600px)");
    expect($("style").text()).toBe("p{color:red}");
  });

  it("keeps XML references in style text instead of treating them as CSS", async () => {
    const { output, $ } = await minifyXhtml(
      "<p>x</p>",
      "<style>p::before { content: &quot;a &amp; b&quot;; }</style>"
    );
    expect($("style").text()).toBe('p::before { content: "a & b"; }');
    expect(output).toContain("content: &quot;a &amp; b&quot;;");
  });

  it("preserves CDATA-wrapped CSS byte for byte", async () => {
    const css = '<![CDATA[p::before { content: "<tag>&"; } ul > li { color: red; }]]>';
    const { output } = await minifyXhtml("<ul><li>x</li></ul>", `<style>${css}</style>`);
    expect(output).toContain(`<style>${css}</style>`);
  });

  it.each(["Le café est déjà prêt — été.", "日本語の文章です。", "🙂 © é"])(
    "preserves UTF-8 text without expanding it to numeric references: %s",
    async (text) => {
      const original = xhtml(`<p title="${text}">${text.repeat(20)}</p>`);
      const file = path.join(tempDir, "unicode.xhtml");
      await fs.writeFile(file, original);
      await minifyHTML(file);
      const output = await fs.readFile(file, "utf8");
      const $ = cheerio.load(output, { xmlMode: true });
      expect($("p").text()).toBe(text.repeat(20));
      expect($("p").attr("title")).toBe(text);
      expect(output).not.toMatch(/&#(?:x[\da-f]+|\d+);/i);
      expect(Buffer.byteLength(output)).toBeLessThanOrEqual(Buffer.byteLength(original));
    }
  );

  it("preserves HTML named character references used by EPUB 2 documents", async () => {
    const { output, $ } = await minifyXhtml(
      `<p title="caf&eacute;">Le caf&eacute;&nbsp;&mdash; na&iuml;ve &laquo;&nbsp;x&nbsp;&raquo; 1 &lt; 2 &amp; 3</p>`
    );
    expect($("p").text()).toBe("Le café\u00a0— naïve «\u00a0x\u00a0» 1 < 2 & 3");
    expect($("p").attr("title")).toBe("café");
    expect(output).not.toContain("&amp;eacute;");
  });

  it("preserves the text of CDATA sections outside script and style", async () => {
    const code = 'if (a < b && c[0]> d) { print("<tag>&nbsp;"); }';
    const { output, $ } = await minifyXhtml(`<pre><![CDATA[${code}]]></pre><p>after</p>`);
    expect($("pre").text()).toBe(code);
    expect($("p").text()).toBe("after");
    expect(output).not.toContain("<tag>");
  });

  it("preserves XHTML angle-bracket entities in text and attributes", async () => {
    const { $ } = await minifyXhtml('<p title="&lang;x&rang;">&lang;x&rang;</p>');
    expect($("p").text()).toBe("\u2329x\u232a");
    expect($("p").attr("title")).toBe("\u2329x\u232a");
  });

  it("keeps a CDATA-wrapped script well-formed instead of unwrapping its operators", async () => {
    const script = `//<![CDATA[\nfunction f(a, b, c, d) { if (a < b && c > d) { return "<p>"; } return ""; }\n//]]>`;
    const { output } = await minifyXhtml("<p>x</p>", `<script>${script}</script>`);
    expect(output).toContain(`<script>${script}</script>`);
  });

  it("minifies a plain XHTML script only when the result needs no XML escaping", async () => {
    const plain = await minifyXhtml(
      "<p>x</p>",
      "<script>var total = 1 + 2 ; go( total ) ;</script>"
    );
    expect(plain.output).toContain("<script>var total=3;go(total);</script>");

    // Terser would turn this into `ready&&go()`, which is not well-formed XML.
    const source = "if (ready) { go(); }";
    const guarded = await minifyXhtml(`<p onclick="${source}">x</p>`, `<script>${source}</script>`);
    expect(guarded.output).toContain(`<script>${source}</script>`);
    expect(guarded.$("p").attr("onclick")).toBe(source);
    expect(guarded.output).not.toContain("&&");
  });

  it("keeps a script when minification would introduce a CDATA terminator in XML text", async () => {
    const source = "window.marker = `\\x5d\\x5d\\x3e`;";
    const { output, $ } = await minifyXhtml("<p>x</p>", `<script>${source}</script>`);
    expect(output).not.toContain("]]>");
    expect($("script").text()).toBe(source);
    const context = { window: { marker: "" } };
    runInNewContext($("script").text(), context);
    expect(context.window.marker).toBe("]]>");
  });

  it.each(["for (;;);", "while (poll());"])(
    "preserves the required empty statement in scripts and handlers: %s",
    async (source) => {
      const { $ } = await minifyXhtml(`<p onclick="${source}">x</p>`, `<script>${source}</script>`);
      expect(() => new Script($("script").text())).not.toThrow();
      expect(() => new Script(`(function () { ${$("p").attr("onclick")} })`)).not.toThrow();
    }
  );

  it("keeps @import rules of inline stylesheets", async () => {
    const { $ } = await minifyXhtml(
      "<p>x</p>",
      "<style>@import url(base.css); p { color: red; }</style>"
    );
    expect($("style").text()).toMatch(/@import url\(base\.css\);\s*p\{color:red\}/);
  });
});

const sampleCSS = `body {    color: red;    font-size: 16px;  } /* comment */`;
const expectedMinifiedCSS = `body{color:red;font-size:16px}`;
const tempCSSFile = path.join(tempDir, "test.css");

describe("minifyCSS", () => {
  beforeEach(async () => {
    await fs.ensureDir(tempDir);
    await fs.writeFile(tempCSSFile, sampleCSS);
  });

  afterEach(async () => {
    await fs.remove(tempDir);
  });

  it("minifies CSS file as expected", async () => {
    // Import minifyCSS here to avoid hoisting issues
    const { minifyCSS } = await import("./html-processor");
    await minifyCSS(tempCSSFile);
    const result = await fs.readFile(tempCSSFile, "utf8");
    expect(result.replace(/\s+/g, "")).toBe(expectedMinifiedCSS.replace(/\s+/g, ""));
  });

  it("keeps @import rules instead of inlining or dropping them", async () => {
    const { minifyCSS } = await import("./html-processor");
    await fs.writeFile(path.join(tempDir, "base.css"), "h1 { margin: 0; }");
    await fs.writeFile(
      tempCSSFile,
      `@import "base.css";\n@import url(missing.css) screen;\np { color: red; }`
    );
    await minifyCSS(tempCSSFile);
    expect(await fs.readFile(tempCSSFile, "utf8")).toBe(
      "@import url(base.css);@import url(missing.css) screen;p{color:red}"
    );
  });

  it("keeps the original stylesheet when the minifier cannot parse it without loss", async () => {
    const { minifyCSS } = await import("./html-processor");
    for (const css of [
      ".a { color: red; &:hover { color: blue; } }",
      "@layer base { p { margin: 0; } }\n@layer base, theme;",
    ]) {
      await fs.writeFile(tempCSSFile, css);
      await minifyCSS(tempCSSFile);
      expect(await fs.readFile(tempCSSFile, "utf8")).toBe(css);
    }
  });
});
