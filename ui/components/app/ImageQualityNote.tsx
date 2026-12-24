import type { ReactNode } from "react";
import type { Job } from "../../lib/api.js";
import type { Translate } from "../../lib/i18n.js";

export function ImageQualityNote({
  images,
  t,
  language,
}: {
  images: NonNullable<NonNullable<Job["summary"]>["images"]>;
  t: Translate;
  language: string;
}): ReactNode {
  const lines = [
    ...(images.lowestSsim === null
      ? []
      : [
          t("qualityChecked", {
            count: images.checked,
            // Round down: the displayed score must never overstate fidelity.
            score: (Math.floor(images.lowestSsim * 100) / 100).toLocaleString(language, {
              minimumFractionDigits: 2,
              maximumFractionDigits: 2,
            }),
          }),
        ]),
    ...(images.toWebp > 0 ? [t("qualityWebp", { count: images.toWebp })] : []),
    ...(images.grayscale > 0 ? [t("qualityGrayscale", { count: images.grayscale })] : []),
    ...(images.fallback > 0 ? [t("qualityFallback", { count: images.fallback })] : []),
    ...(images.keptOriginal > 0 ? [t("qualityKept", { count: images.keptOriginal })] : []),
  ];
  if (lines.length === 0) return null;
  return (
    <ul id="image-quality" className="mt-3 space-y-1 text-[11px] text-muted-foreground">
      {lines.map((line) => (
        <li key={line}>{line}</li>
      ))}
    </ul>
  );
}
