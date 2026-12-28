import type { ReactNode } from "react";
import { Alert, AlertDescription } from "../ui/alert.js";
import type { Diagnosis } from "../../lib/api.js";
import type { Translate } from "../../lib/i18n.js";
import { cn } from "../../lib/utils.js";
import { BookWeight } from "./BookWeight.js";
import { Metrics } from "./Metrics.js";

export function DiagnosisPanel({
  diagnosis,
  t,
  size,
  language,
}: {
  diagnosis: Diagnosis;
  t: Translate;
  size: (bytes: number) => string;
  language: string;
}): ReactNode {
  const { images, accessibility: a11y } = diagnosis;
  const has = (code: Diagnosis["codes"][number]) => diagnosis.codes.includes(code);
  const share = images.archivePercent?.toLocaleString(language, { maximumFractionDigits: 1 });
  const percent = share === undefined ? "—" : share + " %";
  const categoryShare = (category: "fonts" | "media") => {
    const bytes = diagnosis.weight?.categories.find((entry) => entry.category === category)?.bytes;
    return (((bytes ?? 0) / diagnosis.archiveBytes) * 100).toLocaleString(language, {
      maximumFractionDigits: 1,
    });
  };
  type Finding = { warning: boolean; text: string };
  const finding = (warning: boolean, text: string): Finding => ({ warning, text });
  const optimization: Finding[] = [
    ...(has("missing-references")
      ? [finding(true, t("findMissingReferences", { count: diagnosis.missingReferences }))]
      : []),
    ...(has("damaged-images")
      ? [finding(true, t("findDamagedImages", { count: images.damaged }))]
      : []),
    ...(has("missing-epub3-nav") ? [finding(true, t("findMissingNav"))] : []),
    ...(has("image-heavy") ? [finding(false, t("findImageHeavy", { percent: share ?? "" }))] : []),
    ...(has("media-heavy")
      ? [finding(false, t("findMediaHeavy", { percent: categoryShare("media") }))]
      : []),
    ...(has("font-heavy")
      ? [finding(false, t("findFontHeavy", { percent: categoryShare("fonts") }))]
      : []),
    ...(has("large-raster-images")
      ? [finding(false, t("findLargeImages", { count: images.large }))]
      : []),
    ...(has("png-conversion-candidates")
      ? [finding(false, t("findPngCandidates", { count: images.pngCandidates }))]
      : []),
    ...(has("unused-images")
      ? [finding(false, t("findUnusedImages", { count: images.unused }))]
      : []),
    ...(has("webp-images") ? [finding(false, t("findWebp", { count: images.webp }))] : []),
  ];
  const accessibility: Finding[] = [
    ...(has("a11y-images-without-text-alternative")
      ? [
          finding(
            true,
            t("a11yImages", { count: a11y.imagesWithoutTextAlternative, total: a11y.images })
          ),
        ]
      : []),
    ...(has("a11y-missing-package-language") ? [finding(true, t("a11yPackageLanguage"))] : []),
    ...(has("a11y-documents-without-language")
      ? [
          finding(
            true,
            t("a11yDocuments", { count: a11y.documentsWithoutLanguage, total: a11y.documents })
          ),
        ]
      : []),
    ...(has("a11y-missing-metadata")
      ? [finding(true, t("a11yMetadata", { names: a11y.missingMetadata.join(", ") }))]
      : []),
    ...(has("a11y-page-breaks-without-page-list")
      ? [finding(true, t("a11yPageList", { count: a11y.pageBreaks }))]
      : []),
    ...(has("a11y-empty-alt")
      ? [finding(false, t("a11yEmptyAlt", { count: a11y.emptyAlt, total: a11y.images }))]
      : []),
  ];

  if (diagnosis.blocked)
    return (
      <Alert id="diagnosis" variant="destructive" className="mt-6">
        <AlertDescription>
          {t(has("internal-dtd") ? "blockedDtd" : has("drm") ? "blockedDrm" : "blockedGeneric")}
        </AlertDescription>
      </Alert>
    );
  return (
    <div id="diagnosis">
      <Metrics
        t={t}
        values={[
          ["archiveSize", size(diagnosis.archiveBytes)],
          ["imagesShare", percent],
          ["documentsCount", diagnosis.documents.toLocaleString(language)],
        ]}
      />
      {diagnosis.weight && (
        <BookWeight
          weight={diagnosis.weight}
          archiveBytes={diagnosis.archiveBytes}
          t={t}
          size={size}
          language={language}
        />
      )}
      <div className="grid gap-6 sm:grid-cols-2">
        {(
          [
            ["optimizationHeading", optimization],
            ["accessibilityHeading", accessibility],
          ] as const
        ).map(([heading, findings]) => (
          <section key={heading}>
            <h3 className="mb-2 text-xs font-semibold tracking-tight">{t(heading)}</h3>
            <ul className="space-y-2 text-xs leading-relaxed">
              {findings.length === 0 && <li className="text-muted-foreground">{t("noFinding")}</li>}
              {findings.map(({ warning, text }) => (
                <li key={text} className="flex items-start gap-2">
                  <i
                    aria-hidden="true"
                    className={cn(
                      "mt-1.5 size-1.5 shrink-0 rounded-full",
                      warning ? "bg-amber-500" : "bg-muted-foreground/50"
                    )}
                  />
                  <span className={cn(!warning && "text-muted-foreground")}>{text}</span>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
      <p className="mt-5 text-[11px] text-muted-foreground">{t("a11yNote")}</p>
    </div>
  );
}
