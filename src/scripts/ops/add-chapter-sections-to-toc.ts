import {
  reportError,
  reportInfo,
  reportWarning,
  reportWarningToStdout,
} from "../../utils/diagnostics.js";
import { pathToFileURL } from "node:url";
import fs from "fs-extra";
import * as cheerio from "cheerio";
import { getTOCFiles, getContentPath } from "../../utils/epub-utils.js";
import { getTempDir, isEntryPoint, type RunOpts } from "../utils.js";
import { normalizeNCXNavigation } from "./ncx.js";
import {
  DEFAULT_AUTHOR_WORKFLOW_CONFIG,
  hasAnyClass,
  navigationHref,
  referenceTargetsFile,
  resolveAuthorWorkflowHref,
  type AuthorWorkflowConfig,
} from "../../utils/author-workflow-config.js";

/**
 * Interface for a chapter section
 */
interface Section {
  href: string;
  text: string;
}

/**
 * Interface for a chapter with its sections
 */
interface Chapter {
  href: string;
  text: string;
  sections: Section[];
  /** True when the entry links to the configured cover document. */
  cover?: boolean;
}

/**
 * Extracts chapter structure with subsections from the configured manual summary page
 * @param sommaireFilePath Path to the manual summary file
 * @returns Array of chapters with their subsections
 */
async function extractChapterStructure(
  epubDir: string,
  sommaireFilePath: string,
  coverFile: string,
  authorConfig: AuthorWorkflowConfig,
  insertedCoverHref?: string
): Promise<Chapter[]> {
  try {
    reportInfo(`Reading manual sommaire from: ${sommaireFilePath}`);

    const content = await fs.readFile(sommaireFilePath, "utf8");
    const $ = cheerio.load(content, { xmlMode: true });

    const chapters: Chapter[] = [];
    let currentChapter: Chapter | null = null;

    // Parse all paragraphs in the sommaire
    $("p").each((_, elem) => {
      const $p = $(elem);
      const classes = $p.attr("class") || "";
      const $link = $p.find("a");

      if ($link.length === 0) return;

      const href = $link.attr("href") || "";
      // Only entries from the original summary can own sections. A generated
      // cover may precede an unassigned introduction after self-link removal.
      if (href === insertedCoverHref) return;
      const text = $link.text().trim();
      const targetsCover = referenceTargetsFile(epubDir, sommaireFilePath, href, coverFile);

      // Class mappings come from the optional author workflow configuration.
      if (hasAnyClass(classes, authorConfig.chapterClasses)) {
        // Save previous chapter if it exists
        if (currentChapter) {
          chapters.push(currentChapter);
        }

        // Start a new chapter
        currentChapter = {
          href,
          text,
          sections: [],
          cover: targetsCover,
        };
      } else if (hasAnyClass(classes, authorConfig.sectionClasses) && currentChapter) {
        // A cover entry owns only destinations inside the cover document, such as
        // a dedication. Others would break reading order when nested under it.
        if (currentChapter.cover && !targetsCover) return;
        currentChapter.sections.push({ href, text });
      }
    });

    // Don't forget to add the last chapter
    if (currentChapter) {
      chapters.push(currentChapter);
    }

    reportInfo(`Found ${chapters.length} chapters with subsections`);

    // Log chapters with sections for debugging
    const chaptersWithSections = chapters.filter((ch) => ch.sections.length > 0);
    reportInfo(
      `Chapters with subsections: ${chaptersWithSections.map((ch) => `${ch.text} (${ch.sections.length} sections)`).join(", ")}`
    );

    return chapters;
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    reportError(`Failed to extract chapter structure: ${errorMessage}`);
    return [];
  }
}

function targetFile(owner: string, href: string | undefined): string | undefined {
  if (!href) return undefined;
  try {
    const url = new URL(href, pathToFileURL(owner));
    url.hash = "";
    return url.href;
  } catch {
    return undefined;
  }
}

function chapterMatcher($: cheerio.CheerioAPI, summary: string, navigation: string, ncx: boolean) {
  // Snapshot before inserting sections so a newly added link cannot match a chapter.
  const toc = $('nav[epub\\:type~="toc"], nav[role="doc-toc"]').first();
  const items = ncx ? $("navMap navPoint") : toc.length ? toc.find("li") : $("li");
  const entries = items.toArray().map((node) => {
    const item = $(node);
    const link = item.children(ncx ? "content" : "a").first();
    return {
      item,
      target: targetFile(navigation, link.attr(ncx ? "src" : "href")),
      title: (ncx ? item.children("navLabel").find("text") : link).text().trim(),
    };
  });
  return (chapter: Chapter) => {
    const target = targetFile(summary, chapter.href);
    const sameFile = target ? entries.filter((entry) => entry.target === target) : [];
    // Sections added by an earlier author run share the chapter's document.
    // Keep only the outermost entries so the chapter itself is still found.
    const matches = sameFile.filter(
      (entry) =>
        !sameFile.some(
          (other) => other !== entry && entry.item.parents().toArray().includes(other.item[0]!)
        )
    );
    if (matches.length === 1) return matches[0]?.item;
    // Multiple points may share a document. Never guess between ambiguous titles.
    const byTitle = (matches.length ? matches : entries).filter(
      (entry) => chapter.text && entry.title === chapter.text
    );
    return byTitle.length === 1 ? byTitle[0]?.item : undefined;
  };
}

/**
 * Updates EPUB3 navigation file to include chapter subsections
 * @param navFilePath Path to the EPUB3 navigation file
 * @param chapters Array of chapters with subsections
 */
async function updateEPUB3NavigationWithSections(
  navFilePath: string,
  summary: string,
  chapters: Chapter[],
  sectionNavClass: string
): Promise<void> {
  try {
    reportInfo(`Adding chapter subsections to EPUB3 navigation file: ${navFilePath}`);

    const content = await fs.readFile(navFilePath, "utf8");
    const $ = cheerio.load(content, { xmlMode: true });

    const findChapter = chapterMatcher($, summary, navFilePath, false);
    // Process each chapter that has subsections
    for (const chapter of chapters) {
      if (chapter.sections.length === 0) continue;

      const $chapterLi = findChapter(chapter);
      if ($chapterLi) {
        // Check if subsections already exist
        const existingOl = $chapterLi.find("> ol");

        if (existingOl.length === 0) {
          // Create a new nested <ol> for subsections
          const $nestedOl = $("<ol></ol>");

          for (const section of chapter.sections) {
            const $sectionLi = $(`<li class="${sectionNavClass}"></li>`);
            const $sectionLink = $("<a/>")
              .attr("href", navigationHref(summary, navFilePath, section.href))
              .attr("class", sectionNavClass)
              .text(section.text);
            $sectionLi.append($sectionLink);
            $nestedOl.append($sectionLi);
          }

          $chapterLi.append($nestedOl);
          reportInfo(`Added ${chapter.sections.length} subsections to: ${chapter.text}`);
        } else {
          reportInfo(`Subsections already exist for: ${chapter.text}`);
        }
      } else {
        reportWarningToStdout(`Warning: Could not find chapter in TOC: ${chapter.text}`);
      }
    }

    // Save the updated TOC
    await fs.writeFile(navFilePath, $.xml());
    reportInfo("Successfully updated EPUB3 navigation file with chapter subsections");
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    reportWarning(`Failed to update EPUB3 navigation file: ${errorMessage}`);
  }
}

/**
 * Updates EPUB2 NCX file to include chapter subsections
 * @param ncxFilePath Path to the EPUB2 NCX file
 * @param chapters Array of chapters with subsections
 */
async function updateEPUB2NCXWithSections(
  ncxFilePath: string,
  summary: string,
  chapters: Chapter[]
): Promise<void> {
  try {
    reportInfo(`Adding chapter subsections to EPUB2 NCX file: ${ncxFilePath}`);

    const content = await fs.readFile(ncxFilePath, "utf8");
    const $ = cheerio.load(content, { xmlMode: true });

    let globalPlayOrder = 1;

    // First, find the highest playOrder to know where to start
    $("navPoint").each((_, el) => {
      const playOrder = parseInt($(el).attr("playOrder") || "1");
      if (playOrder > globalPlayOrder) {
        globalPlayOrder = playOrder;
      }
    });

    const findChapter = chapterMatcher($, summary, ncxFilePath, true);
    // Process each chapter that has subsections
    for (const chapter of chapters) {
      if (chapter.sections.length === 0) continue;

      const $chapterNavPoint = findChapter(chapter);
      if ($chapterNavPoint) {
        // Check if subsections already exist
        const existingSubNavPoints = $chapterNavPoint.find("> navPoint");

        if (existingSubNavPoints.length === 0) {
          // Add subsections as nested navPoints
          for (const [i, section] of chapter.sections.entries()) {
            globalPlayOrder++;

            const navPointId = `${$chapterNavPoint.attr("id")}-section-${i + 1}`;
            const sectionNavPoint = $(`
              <navPoint>
                <navLabel>
                  <text/>
                </navLabel>
                <content/>
              </navPoint>
            `);

            sectionNavPoint
              .filter("navPoint")
              .attr("id", navPointId)
              .attr("playOrder", String(globalPlayOrder));
            sectionNavPoint.find("text").text(section.text);
            sectionNavPoint
              .find("content")
              .attr("src", navigationHref(summary, ncxFilePath, section.href));
            $chapterNavPoint.append(sectionNavPoint);
          }

          reportInfo(`Added ${chapter.sections.length} subsections to NCX: ${chapter.text}`);
        } else {
          reportInfo(`Subsections already exist in NCX for: ${chapter.text}`);
        }
      } else {
        reportWarningToStdout(`Warning: Could not find chapter in NCX: ${chapter.text}`);
      }
    }

    normalizeNCXNavigation($);

    // Save the updated NCX
    await fs.writeFile(ncxFilePath, $.xml());
    reportInfo("Successfully updated EPUB2 NCX file with chapter subsections");
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    reportWarning(`Failed to update EPUB2 NCX file: ${errorMessage}`);
  }
}

/**
 * Main function to add chapter sections to TOC files
 */
export async function run(opts: RunOpts = {}, insertedCoverHref?: string): Promise<void> {
  const extractedDir = opts.tempDir ?? getTempDir();
  const authorConfig = opts.authorConfig ?? DEFAULT_AUTHOR_WORKFLOW_CONFIG;

  reportInfo("Discovering TOC files and content directory...");

  const contentPath = await getContentPath(extractedDir);
  const tocFiles = await getTOCFiles(extractedDir);

  if (!tocFiles.epub3Nav && !tocFiles.epub2Ncx) {
    reportInfo("No TOC files found. Skipping chapter section updates.");
    return;
  }

  const sommaireFilePath = resolveAuthorWorkflowHref(
    contentPath,
    authorConfig.summaryHref,
    "author summary href"
  );

  if (!(await fs.pathExists(sommaireFilePath))) {
    reportInfo(`Manual sommaire file not found at: ${sommaireFilePath}`);
    reportInfo("Skipping chapter section updates.");
    return;
  }

  const coverFile = resolveAuthorWorkflowHref(
    contentPath,
    authorConfig.coverHref,
    "author cover href"
  );
  const chapters = await extractChapterStructure(
    extractedDir,
    sommaireFilePath,
    coverFile,
    authorConfig,
    insertedCoverHref
  );
  if (chapters.length === 0) {
    reportInfo("No chapters found in manual sommaire. Skipping updates.");
    return;
  }

  const chaptersWithSections = chapters.filter((ch) => ch.sections.length > 0);
  if (chaptersWithSections.length === 0) {
    reportInfo("No chapters with subsections found. Skipping updates.");
    return;
  }

  if (tocFiles.epub3Nav) {
    await updateEPUB3NavigationWithSections(
      tocFiles.epub3Nav,
      sommaireFilePath,
      chaptersWithSections,
      authorConfig.sectionNavClass
    );
  } else {
    reportInfo("No EPUB3 navigation file found");
  }

  if (tocFiles.epub2Ncx) {
    await updateEPUB2NCXWithSections(tocFiles.epub2Ncx, sommaireFilePath, chaptersWithSections);
  } else {
    reportInfo("No EPUB2 NCX file found");
  }

  reportInfo("Chapter section updates completed successfully");
}

if (isEntryPoint(import.meta.url)) {
  run().catch((err) => {
    reportError(err);
    process.exit(1);
  });
}
