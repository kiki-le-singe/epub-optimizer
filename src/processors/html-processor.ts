import { reportInfo } from "../utils/diagnostics.js";
import fs from "fs-extra";
import path from "node:path";
import CleanCSS from "clean-css";
import * as cheerio from "cheerio";
import { minify as terserMinify } from "terser";
import { isXHTMLContent, normalizeNamedEntities, normalizeVoidElements } from "../utils/xhtml.js";
import { collectFiles, forEachFileLimited, hasExtension } from "../utils/files.js";
import { collectManifestResources } from "../utils/epub-utils.js";
import { xhtmlStructure } from "../utils/xhtml-structure.js";

const HTML_EXTENSIONS = new Set([".xhtml", ".html"]);
const CSS_EXTENSIONS = new Set([".css"]);
const XHTML_QUERY = {
  mediaTypes: new Set(["application/xhtml+xml"]),
  extensions: new Set([".xhtml"]),
};
/** Script types that contain JavaScript; others, such as JSON or templates, stay as written. */
const JAVASCRIPT_TYPES: ReadonlySet<string> = new Set([
  "",
  "text/javascript",
  "text/ecmascript",
  "text/jscript",
  "application/javascript",
  "application/x-javascript",
  "application/ecmascript",
  "module",
]);
const EVENT_ATTRIBUTE_RE = /^on[a-z]{3,}$/;
/** Conditional comments, and those marked as important with `!` or `#`. */
const KEPT_COMMENT_RE = /^\[if\s[^\]]+]|\[endif]$|^!|^\s*#/;
const XML_MARKUP_RE = /[<&]|\]\]>/;
/** What would end a script or a style early, or hide its end, in a page that is not XHTML. */
const HTML_MARKUP_RE = /<\/(?:script|style)|<!--/i;

/** The part of a parsed node used here: cheerio does not export the node types. */
interface MarkupNode {
  type: string;
  name?: string;
  data?: string;
  attribs?: Record<string, string>;
  children?: MarkupNode[];
}

/**
 * CleanCSS reports unsupported syntax as warnings and may still return a
 * partial stylesheet. Accept only a complete, smaller result. Inline
 * declarations and media queries need a temporary rule for its CSS parser.
 */
function minifyCssText(text: string, type?: string, markup?: RegExp): string {
  // Serialized XML references and CDATA are not raw CSS. Passing them through
  // a CSS parser can truncate references or discard the CDATA wrapper.
  if (markup?.test(text)) return text;
  const input =
    type === "inline" ? `*{${text}}` : type === "media" ? `@media ${text}{a{top:0}}` : text;
  const result = new CleanCSS({
    // Retain the existing optimization levels for external and embedded CSS.
    level: type === "external" ? 2 : 1,
    inline: false,
  }).minify(input);
  if (result.errors.length > 0 || result.warnings.length > 0) return text;

  let styles = result.styles;
  if (type === "inline" || type === "media") {
    const match = styles.match(
      type === "inline" ? /^\*\{([\s\S]*)\}$/ : /^@media ([\s\S]*?)\s*\{[\s\S]*\}$/
    );
    if (match?.[1] === undefined) return text;
    styles = match[1];
  }
  // A safe input can produce markup delimiters through CSS escape shortening.
  if (markup?.test(styles)) return text;
  return Buffer.byteLength(styles) < Buffer.byteLength(text) ? styles : text;
}

/**
 * Minify a script body or event attribute. In an XHTML document the code is XML
 * character data, so `<`, `&` and `]]>` are unsafe: CDATA-wrapped or
 * entity-escaped code is kept byte for byte, and a result that would need
 * escaping (for example `a&&b()`) is discarded in favour of the original.
 */
async function minifyJsText(text: string, inline: boolean, markup: RegExp): Promise<string> {
  if (markup.test(text)) return text;
  try {
    const { code } = await terserMinify(text, {
      parse: { bare_returns: inline },
      // Attributes are written between double quotes.
      format: { quote_style: inline ? 1 : 0 },
    });
    // Terser retains semicolons that form a required empty statement, such as
    // the body of `while (poll());`. Keep its output syntactically complete.
    if (code === undefined || markup.test(code)) return text;
    return Buffer.byteLength(code) < Buffer.byteLength(text) ? code : text;
  } catch {
    return text;
  }
}

const escapeText = (text = ""): string =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * Remove the comments of an element, and re-express its CDATA sections as
 * escaped character data, which is equivalent XML: the next steps can then read
 * the page without taking the content of a section for markup. The list is
 * rebuilt once, because a crafted page can contain a huge number of comments.
 */
function simplifyChildren(parent: MarkupNode): void {
  const children = (parent.children ?? []).flatMap((node) => {
    if (node.type === "comment") return KEPT_COMMENT_RE.test(node.data ?? "") ? [node] : [];
    if (node.type !== "cdata") return [node];
    return (node.children ?? []).map((text) =>
      Object.assign(text, { data: escapeText(text.data) })
    );
  });
  children.forEach((node, index) =>
    Object.assign(node, {
      parent,
      prev: children[index - 1] ?? null,
      next: children[index + 1] ?? null,
    })
  );
  parent.children = children;
}

/**
 * Remove comments and minify the styles and scripts of a parsed document. Its
 * elements, their order and their text stay as they are: no HTML rule is
 * applied, because they would move or close elements that XHTML allows.
 */
async function minifyMarkup($: cheerio.CheerioAPI, xhtml: boolean): Promise<void> {
  const markup = xhtml ? XML_MARKUP_RE : HTML_MARKUP_RE;
  simplifyChildren($.root()[0] as unknown as MarkupNode);

  for (const element of $("*").toArray() as unknown as MarkupNode[]) {
    const name = element.name?.split(":").at(-1)?.toLowerCase() ?? "";
    const isCode = name === "script" || name === "style";
    if (!isCode) simplifyChildren(element);
    const attributes = element.attribs ?? {};
    const type = (attributes.type ?? "").split(";", 1)[0]!.trim().toLowerCase();
    const isStyle = name === "style" && (type === "" || type === "text/css");
    const isStylesheet =
      isStyle || (name === "link" && /\bstylesheet\b/i.test(attributes.rel ?? ""));

    for (const [attribute, value] of Object.entries(attributes)) {
      if (attribute === "class")
        attributes.class = value.replace(/[ \n\r\t\f]+/g, " ").replace(/^ | $/g, "");
      else if (attribute === "style")
        attributes.style = minifyCssText(value.trim(), "inline", markup);
      else if (attribute === "media" && isStylesheet)
        attributes.media = minifyCssText(value.trim(), "media", markup);
      else if (EVENT_ATTRIBUTE_RE.test(attribute))
        attributes[attribute] = await minifyJsText(value.trim(), true, markup);
    }

    // Anything else than plain text, such as a CDATA section, stays as written.
    const [content, ...others] = isCode ? (element.children ?? []) : [];
    if (content?.type !== "text" || content.data === undefined || others.length) continue;
    if (isStyle) content.data = minifyCssText(content.data, undefined, markup);
    else if (name === "script" && JAVASCRIPT_TYPES.has(type))
      content.data = await minifyJsText(content.data, false, markup);
  }
}

/**
 * Process HTML and CSS files in a directory recursively.
 * Minifies HTML/XHTML and CSS files in parallel (bounded) to reduce file size.
 * @param dir Directory to process
 * @throws Error if any file fails to minify
 */
async function processHTML(dir: string): Promise<void> {
  try {
    const [archiveFiles, manifestFiles] = await Promise.all([
      collectFiles(
        dir,
        (filePath) =>
          hasExtension(filePath, HTML_EXTENSIONS) || hasExtension(filePath, CSS_EXTENSIONS)
      ),
      collectManifestResources(dir, XHTML_QUERY),
    ]);
    const xhtmlFiles = new Set(manifestFiles.map((file) => path.resolve(file)));
    const files = [...new Set([...archiveFiles.map((file) => path.resolve(file)), ...xhtmlFiles])];

    await forEachFileLimited(files, async (filePath) => {
      if (hasExtension(filePath, CSS_EXTENSIONS) && !xhtmlFiles.has(filePath)) {
        await minifyCSS(filePath);
      } else {
        await minifyHTML(filePath, { xhtml: xhtmlFiles.has(filePath) });
      }
    });
  } catch (error) {
    throw new Error(
      `Failed to process HTML/CSS in ${dir}: ${
        error instanceof Error ? error.message : String(error)
      }`,
      { cause: error }
    );
  }
}

/**
 * Minify HTML/XHTML file using cheerio
 * @param filePath Path to HTML/XHTML file
 * @throws Error if minification fails
 */
async function minifyHTML(filePath: string, options: { xhtml?: boolean } = {}): Promise<void> {
  try {
    const content = await fs.readFile(filePath, "utf8");
    // Detect XHTML by content first — the file extension may be `.html` even
    // for true XHTML (the EPUB spec doesn't mandate `.xhtml`). Extension is
    // kept as a fallback signal.
    const isXHTML =
      options.xhtml === true ||
      isXHTMLContent(content) ||
      hasExtension(filePath, XHTML_QUERY.extensions);
    // Pre-close HTML5-style void elements before the XML parser sees them.
    // Otherwise cheerio xmlMode treats `<link …>` as an opening tag and nests
    // subsequent siblings inside it, producing invalid XHTML.
    // Named references become numeric so output does not depend on an HTML
    // entity DTD to resolve the intended characters.
    const normalized = isXHTML ? normalizeNamedEntities(normalizeVoidElements(content)) : content;
    // Preserve the spelling of references and UTF-8 characters. Decoding and
    // serializing them again encodes style bodies as XML entities, which the
    // subsequent HTML/CSS minifier interprets as CSS syntax instead of text.
    const $ = cheerio.load(normalized, isXHTML ? { xml: { decodeEntities: false } } : {});
    const originalStructure = isXHTML ? xhtmlStructure($) : undefined;
    await minifyMarkup($, isXHTML);
    // Use .xml() for XHTML to preserve XML structure (self-closing tags, etc.)
    const minified = isXHTML ? $.xml() : $.html();
    // Nothing above should change the structure: this check protects the book if something does.
    if (
      isXHTML &&
      xhtmlStructure(cheerio.load(minified, { xml: { decodeEntities: false } })) !==
        originalStructure
    ) {
      reportInfo(
        `Keeping original ${path.basename(filePath)}: XHTML minification changed document structure.`
      );
      return;
    }
    await fs.writeFile(filePath, minified);
  } catch (error) {
    throw new Error(
      `Failed to minify HTML file ${path.basename(filePath)}: ${
        error instanceof Error ? error.message : String(error)
      }`,
      { cause: error }
    );
  }
}

/**
 * Minify CSS file using CleanCSS
 * @param filePath Path to CSS file
 * @throws Error if minification fails
 */
async function minifyCSS(filePath: string): Promise<void> {
  try {
    const content = await fs.readFile(filePath, "utf8");
    // Keep @import rules as written: by default CleanCSS inlines them from the
    // current working directory, not from the stylesheet's own directory, and
    // drops the rule when the file is not found there.
    const minified = minifyCssText(content, "external");
    if (minified === content) {
      reportInfo(
        `Keeping original ${path.basename(filePath)}: CSS minification offered no safe reduction`
      );
      return;
    }
    await fs.writeFile(filePath, minified);
  } catch (error) {
    throw new Error(
      `Failed to minify CSS file ${path.basename(filePath)}: ${
        error instanceof Error ? error.message : String(error)
      }`,
      { cause: error }
    );
  }
}

export { processHTML, minifyHTML, minifyCSS };
