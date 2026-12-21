import { useState, type ReactNode } from "react";
import type { UiImageComparison } from "../../../src/ui/images.js";
import type { Translate } from "../../lib/i18n.js";

// Round down: the displayed score must never overstate fidelity.
const score = (ssim: number, language: string) =>
  (Math.floor(ssim * 100) / 100).toLocaleString(language, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

/**
 * Before/after previews of the changed images, least faithful first. Images load only once
 * the section is opened; the page shows numbers, never names taken from the book.
 */
export function ImageComparison({
  jobId,
  comparisons,
  t,
  language,
  size,
}: {
  jobId: string;
  comparisons: UiImageComparison[];
  t: Translate;
  language: string;
  size: (bytes: number) => string;
}): ReactNode {
  const [open, setOpen] = useState(false);
  if (comparisons.length === 0) return null;
  return (
    <details
      id="image-comparison"
      className="mt-4 rounded-lg border"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="cursor-pointer px-3.5 py-3 text-xs font-semibold">
        {t("compareImages", { count: comparisons.length })}
      </summary>
      {open && (
        <div className="border-t px-3.5 pt-3 pb-3.5">
          <p className="text-[11px] leading-relaxed text-muted-foreground">
            {t("compareDescription")}
          </p>
          <ol className="mt-3 grid gap-3">
            {comparisons.map((item, index) => (
              <li key={index} className="rounded-md border p-2.5">
                <div className="grid grid-cols-2 gap-2.5">
                  {(["before", "after"] as const).map((side) => {
                    const src = `/api/jobs/${jobId}/images/${index}/${side}`;
                    return (
                      <figure key={side} className="min-w-0">
                        <a href={src} target="_blank" rel="noopener noreferrer">
                          <img
                            src={src}
                            alt={t(side === "before" ? "imageBeforeAlt" : "imageAfterAlt", {
                              number: index + 1,
                            })}
                            loading="lazy"
                            className="h-44 w-full rounded bg-muted object-contain"
                          />
                        </a>
                        <figcaption className="mt-1 text-[11px] text-muted-foreground">
                          {t(side === "before" ? "imageBefore" : "imageAfter")} ·{" "}
                          {size(side === "before" ? item.beforeBytes : item.afterBytes)}
                        </figcaption>
                      </figure>
                    );
                  })}
                </div>
                <p className="mt-2 text-[11px]">
                  {t("compareScore", { score: score(item.ssim, language) })}
                  {item.operations.includes("to-webp") && ` · ${t("compareWebp")}`}
                  {item.fallback && ` · ${t("compareFallback")}`}
                </p>
              </li>
            ))}
          </ol>
        </div>
      )}
    </details>
  );
}
