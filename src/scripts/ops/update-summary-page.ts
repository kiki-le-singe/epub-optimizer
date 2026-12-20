import { reportError, reportInfo, reportWarningToStdout } from "../../utils/diagnostics.js";
import fs from "fs-extra";
import * as cheerio from "cheerio";
import { getCoverLabel } from "../../utils/i18n.js";
import { getContentPath } from "../../utils/epub-utils.js";
import { getLang, getTempDir, isEntryPoint, type RunOpts } from "../utils.js";
import {
  createOwnerRelativeHref,
  DEFAULT_AUTHOR_WORKFLOW_CONFIG,
  hasAnyClass,
  isSummarySelfLink,
  referenceTargetsFile,
  resolveAuthorWorkflowHref,
} from "../../utils/author-workflow-config.js";

/** Return the owner-relative href only when this run inserted a cover entry. */
export async function run(opts: RunOpts = {}): Promise<string | undefined> {
  const extractedDir = opts.tempDir ?? getTempDir();
  const coverLabel = getCoverLabel(opts.lang ?? getLang());
  const authorConfig = opts.authorConfig ?? DEFAULT_AUTHOR_WORKFLOW_CONFIG;

  const contentDir = await getContentPath(extractedDir);
  const summaryFile = resolveAuthorWorkflowHref(
    contentDir,
    authorConfig.summaryHref,
    "author summary href"
  );
  const coverFile = resolveAuthorWorkflowHref(
    contentDir,
    authorConfig.coverHref,
    "author cover href"
  );

  if (!fs.existsSync(summaryFile)) {
    reportInfo(`Summary file not found at ${summaryFile}, skipping summary update`);
    return;
  }

  reportInfo(`Updating summary page: ${summaryFile}`);

  const content = fs.readFileSync(summaryFile, "utf8");
  const $ = cheerio.load(content, { xmlMode: true });

  $("a[href]").each((_, element) => {
    const link = $(element);
    if (!isSummarySelfLink(extractedDir, summaryFile, link.attr("href"), link.text(), $)) return;
    const paragraph = link.parent("p");
    // Retain targets on the link and in nested formatting, in document order.
    for (const target of [element, ...link.find("*").toArray()]) {
      const span = $("<span/>");
      for (const key of ["id", "xml:id"]) {
        const value = $(target).attr(key);
        if (value) span.attr(key, value);
      }
      if (span.attr("id") || span.attr("xml:id")) link.before(span);
    }
    link.remove();
    if (
      paragraph
        .contents()
        .toArray()
        .every((child) => child.type === "text" && !/[^ \t\n\r]/.test(child.data)) &&
      !paragraph.attr("id") &&
      !paragraph.attr("xml:id")
    )
      paragraph.remove();
  });

  const existingCoverLink = $("a[href]").filter((_, element) =>
    referenceTargetsFile(extractedDir, summaryFile, $(element).attr("href"), coverFile)
  );
  let insertedCoverHref: string | undefined;
  if (existingCoverLink.length === 0) {
    const firstLink = $("p")
      .filter((_, element) =>
        hasAnyClass($(element).attr("class"), [authorConfig.summaryEntryClass])
      )
      .first();
    if (firstLink.length) {
      const coverParagraph = $(`<p class="${authorConfig.summaryEntryClass}" style=""></p>`);
      insertedCoverHref = createOwnerRelativeHref(summaryFile, coverFile);
      coverParagraph.append($("<a/>").attr("href", insertedCoverHref).text(coverLabel));
      firstLink.before(coverParagraph);
      reportInfo("Successfully added cover to summary page");
    } else {
      reportWarningToStdout("Warning: Could not find link paragraphs in summary page");
    }
  } else {
    reportInfo("Cover is already in the summary page");
  }

  fs.writeFileSync(summaryFile, $.xml());
  reportInfo("Summary page updated successfully");
  return insertedCoverHref;
}

if (isEntryPoint(import.meta.url)) {
  run().catch((err) => {
    reportError(err);
    process.exit(1);
  });
}
