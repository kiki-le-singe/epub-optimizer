import fs from "fs-extra";
import path from "node:path";
import { pathToFileURL } from "node:url";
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

interface SummaryEntry {
  href: string;
  text: string;
}

interface SummaryChapter extends SummaryEntry {
  sections: SummaryEntry[];
}

// Derive obligations from the original documents, without consulting the writer
// or its match results. Use the original link position to distinguish duplicates.
function expectedSections(
  $: CheerioAPI,
  file: string,
  ncx: boolean,
  summary: string,
  chapters: SummaryChapter[]
) {
  const expected = new Map<number, string[]>();
  const toc = $('nav[epub\\:type~="toc"], nav[role="doc-toc"]').first();
  const candidates = ncx ? $("navMap navPoint") : toc.length ? toc.find("li") : $("li");
  const positions = new Map(
    $(ncx ? "navPoint" : "a[href]")
      .toArray()
      .map((node, index) => [node, index])
  );
  function destination(owner: string, href: string | undefined) {
    if (!href) return;
    try {
      return new URL(href.split("#")[0] ?? "", pathToFileURL(owner)).href;
    } catch {
      return undefined;
    }
  }
  const parents = candidates.toArray().map((node) => {
    const item = $(node);
    const anchor = item.children("a[href]").first();
    const href = ncx ? item.children("content").attr("src") : anchor.attr("href");
    const identity = ncx ? node : anchor[0];
    return {
      position: identity && positions.get(identity),
      file: destination(file, href),
      title: (ncx ? item.children("navLabel").find("text") : anchor).text().trim(),
      populated: item.children(ncx ? "navPoint" : "ol").length > 0,
    };
  });
  for (const chapter of chapters) {
    if (!chapter.sections.length) continue;
    const target = destination(summary, chapter.href);
    const sameFile = target ? parents.filter((parent) => parent.file === target) : [];
    const matches =
      sameFile.length === 1
        ? sameFile
        : (sameFile.length ? sameFile : parents).filter(
            (parent) => chapter.text && parent.title === chapter.text
          );
    const parent = matches[0];
    // Missing or ambiguous chapters only warn. Never require replacing an existing list.
    if (
      matches.length !== 1 ||
      parent?.position === undefined ||
      parent.populated ||
      expected.has(parent.position)
    )
      continue;
    expected.set(
      parent.position,
      chapter.sections.map((section) =>
        key(navigationHref(summary, file, section.href), section.text)
      )
    );
  }
  return expected;
}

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
  return async (allowed: string[], sections: Map<number, string[]>) => {
    const current = load(await fs.readFile(file, "utf8"), { xmlMode: true });
    const pending = new Map<object, { position: number; values: string[]; seen: number }>();
    let index = 0;
    for (const { item, value } of links(current)) {
      // Inspect the direct parent first. An added section can have exactly the
      // same label and destination as the next original navigation entry.
      const parent = ncx ? item.parent("navPoint") : item.parent("li").parent("ol").parent("li");
      const section = parent[0] && pending.get(parent[0]);
      if (section) {
        if (section.values[section.seen] !== value || (ncx && item.children("navPoint").length))
          throw new Error(
            `Unexpected section text or link in ${file} under navigation entry ${section.position + 1}`
          );
        section.seen++;
        item.remove();
        continue;
      }
      if (value === original[index]) {
        const values = sections.get(index);
        const container = ncx ? item : item.parent("li");
        if (values) {
          if (!container[0]) throw new Error("Missing section parent in " + file);
          pending.set(container[0], { position: index, values, seen: 0 });
        }
        index++;
        continue;
      }
      const addition = allowed.indexOf(value);
      if (addition < 0 || (ncx && item.children("navPoint").length))
        throw new Error("Unexpected author navigation section, text or link: " + file);
      allowed.splice(addition, 1);
      item.remove();
    }
    for (const { position, values, seen } of pending.values())
      if (seen !== values.length)
        throw new Error(`Missing author section in ${file} under navigation entry ${position + 1}`);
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
  const chapters: SummaryChapter[] = [];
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
      let chapter: SummaryChapter | undefined;
      $("p").each((_, node) => {
        const classes = $(node).attr("class");
        const links = $(node).find("a");
        if (!links.length) return;
        const entry = { href: links.attr("href") ?? "", text: links.text().trim() };
        if (hasAnyClass(classes, config.chapterClasses)) {
          chapter = { ...entry, sections: [] };
          chapters.push(chapter);
        } else if (chapter && hasAnyClass(classes, config.sectionClasses))
          chapter.sections.push(entry);
      });
    }
    const sections =
      file === epub3Nav || ncx
        ? expectedSections($, file, ncx, summary, chapters)
        : new Map<number, string[]>();
    const verify = navigationSnapshot($, file, ncx);
    checks.push(() => verify(allowed, sections));
    unchanged.delete(path.relative(root, file).split(path.sep).join("/"));
  }
  return async () => {
    assertEpubTextPreserved(unchanged, await collectEpubTextSnapshot(root));
    for (const check of checks) await check();
  };
}
