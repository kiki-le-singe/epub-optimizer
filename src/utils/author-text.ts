import fs from "fs-extra";
import path from "node:path";
import { load, type CheerioAPI } from "cheerio";
import { getContentPath, getTOCFiles } from "./epub-utils.js";
import { getCoverLabel } from "./i18n.js";
import {
  assertEpubTextPreserved,
  collectEpubTextSnapshot,
  extractDocumentText,
  type EpubTextSnapshot,
} from "./epub-text.js";
import {
  createOwnerRelativeHref,
  hasAnyClass,
  navigationHref,
  isSummarySelfLink,
  referenceTargetsFile,
  resolveAuthorWorkflowHref,
  type AuthorWorkflowConfig,
} from "./author-workflow-config.js";

const key = (href: string | undefined, text: string) => JSON.stringify([href, text]);

// Compare original links in order, independently of the transformed markup.
// Remove only permitted additions from a private DOM before comparing all text.
function navigationSnapshot($: CheerioAPI, file: string, ncx: boolean) {
  const links = (doc: CheerioAPI) =>
    doc(ncx ? "navPoint" : "a[href]")
      .toArray()
      .map((node) => {
        const item = doc(node);
        return {
          item,
          value: ncx
            ? key(
                item.children("content").attr("src"),
                item.children("navLabel").find("text").text()
              )
            : key(item.attr("href"), item.text()),
        };
      });
  const text = (doc: CheerioAPI) =>
    // NCX indentation changes when inserting points. Preserve every label verbatim.
    ncx
      ? JSON.stringify(
          doc("text")
            .toArray()
            .map((node) => doc(node).text())
        )
      : extractDocumentText(doc.xml(), file);
  const original = links($).map((link) => link.value);
  const expected = text($);
  return async (allowed: string[]) => {
    const current = load(await fs.readFile(file, "utf8"), { xmlMode: true });
    let index = 0;
    for (const { item, value } of links(current)) {
      if (value === original[index]) {
        index++;
        continue;
      }
      const addition = allowed.indexOf(value);
      if (addition < 0 || (ncx && item.children("navPoint").length))
        throw new Error("Unexpected author navigation text or link: " + file);
      allowed.splice(addition, 1);
      item.remove();
    }
    if (index !== original.length || text(current) !== expected)
      throw new Error("Author text preservation failed: " + file);
  };
}

export async function prepareAuthorTextCheck(
  root: string,
  config: AuthorWorkflowConfig,
  lang: string,
  before: EpubTextSnapshot
): Promise<() => Promise<void>> {
  const content = await getContentPath(root);
  const summary = resolveAuthorWorkflowHref(content, config.summaryHref, "summary");
  const cover = resolveAuthorWorkflowHref(content, config.coverHref, "cover");
  const { epub3Nav, epub2Ncx } = await getTOCFiles(root);
  const unchanged = new Map(before);
  const checks: Array<() => Promise<void>> = [];
  const sections: Array<{ href: string; text: string }> = [];
  const files = new Set([summary, epub3Nav, epub2Ncx]);
  for (const file of files) {
    if (!file || !(await fs.pathExists(file))) continue;
    const $ = load(await fs.readFile(file, "utf8"), { xmlMode: true });
    const ncx = file === epub2Ncx;
    const allowed: string[] = [];
    const hasCover = $(ncx ? "navPoint > content" : "a[href]")
      .toArray()
      .some((node) => referenceTargetsFile(root, file, $(node).attr(ncx ? "src" : "href"), cover));
    if (!hasCover) allowed.push(key(createOwnerRelativeHref(file, cover), getCoverLabel(lang)));
    if (file === summary) {
      // Only discard indentation when the entire unanchored paragraph disappears.
      $("a[href]").each((_, node) => {
        const href = $(node).attr("href");
        if (!isSummarySelfLink(root, file, href, $(node).text(), $)) return;
        const paragraph = $(node).parent("p");
        const link = $(node);
        if (link.is("[id], [xml\\:id]") || link.find("[id], [xml\\:id]").length)
          link.replaceWith("<span/>");
        else link.remove();
        if (
          paragraph.length &&
          !paragraph.is("[id], [xml\\:id]") &&
          /^[ \t\n\r]*$/.test(paragraph.html() ?? "")
        )
          paragraph.remove();
      });
      let inChapter = false;
      $("p").each((_, node) => {
        const classes = $(node).attr("class");
        const links = $(node).find("a");
        if (!links.length) return;
        if (hasAnyClass(classes, config.chapterClasses)) inChapter = true;
        else if (inChapter && hasAnyClass(classes, config.sectionClasses))
          sections.push({ href: links.attr("href") ?? "", text: links.text().trim() });
      });
    }
    if (file === epub3Nav || ncx)
      allowed.push(
        ...sections.map((section) => key(navigationHref(summary, file, section.href), section.text))
      );
    const verify = navigationSnapshot($, file, ncx);
    checks.push(() => verify(allowed));
    unchanged.delete(path.relative(root, file).split(path.sep).join("/"));
  }
  return async () => {
    assertEpubTextPreserved(unchanged, await collectEpubTextSnapshot(root));
    for (const check of checks) await check();
  };
}
