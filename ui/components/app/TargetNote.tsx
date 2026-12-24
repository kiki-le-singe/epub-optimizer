import type { ReactNode } from "react";
import type { UiLanguage } from "../../../src/ui/translations.js";
import type { Job } from "../../lib/api.js";
import type { Translate } from "../../lib/i18n.js";

/** Says whether the requested maximum size was respected, and what it took. */
export function TargetNote({
  summary,
  canBeLighter,
  language,
  t,
}: {
  summary: NonNullable<Job["summary"]>;
  /** A lighter version, with WebP images, is offered next to this note. */
  canBeLighter: boolean;
  language: UiLanguage;
  t: Translate;
}): ReactNode {
  const { target, outputBytes } = summary;
  if (!target) return null;
  // Rounded up, so that a book just above the limit never seems to respect it.
  const megabytes = (bytes: number) =>
    (Math.ceil(bytes / 10_000) / 100).toLocaleString(language, { maximumFractionDigits: 2 });
  const limit = megabytes(target.bytes);
  return (
    <p id="target" className="mt-3 text-[11px] text-muted-foreground">
      {target.reached
        ? t("targetReached", { limit })
        : t("targetMissed", { limit, size: megabytes(outputBytes) }) +
          (canBeLighter ? "" : " " + t("targetLightest"))}
      {target.imageLimit && " " + t("targetImages", { pixels: target.imageLimit })}
    </p>
  );
}
