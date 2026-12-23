import type { ReactNode } from "react";
import type { Job } from "../../lib/api.js";
import type { Translate } from "../../lib/i18n.js";

const messages = {
  "protected-fonts": "adaptedFonts",
  "fixed-layout": "adaptedLayout",
} as const;

/** Says what the optimizer left alone in a special book, so the result is no surprise. */
export function AdaptationNote({
  adaptations,
  t,
}: {
  adaptations: NonNullable<NonNullable<Job["summary"]>["adaptations"]>;
  t: Translate;
}): ReactNode {
  if (adaptations.length === 0) return null;
  return (
    <ul id="adaptations" className="mt-3 space-y-1 text-[11px] text-muted-foreground">
      {adaptations.map((code) => (
        <li key={code}>{t(messages[code])}</li>
      ))}
    </ul>
  );
}
