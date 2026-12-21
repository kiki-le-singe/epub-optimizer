import type { ReactNode } from "react";
import type { UiKey } from "../../../src/ui/translations.js";
import type { Translate } from "../../lib/i18n.js";
import { cn } from "../../lib/utils.js";

export function Metrics({
  t,
  values,
  highlightLast = false,
  id,
}: {
  t: Translate;
  values: ReadonlyArray<readonly [UiKey, string]>;
  highlightLast?: boolean;
  id?: string;
}): ReactNode {
  return (
    <div id={id} className="my-6 grid grid-cols-3 gap-3">
      {values.map(([key, value], index) => (
        <div key={key} className={cn(index > 0 && "border-l pl-3 sm:pl-5")}>
          <small className="block text-[10px] text-muted-foreground">{t(key)}</small>
          <strong
            className={cn(
              "mt-1 block text-lg font-medium tracking-tight whitespace-nowrap sm:text-3xl",
              index === 2 && highlightLast && "text-primary-text"
            )}
          >
            {value}
          </strong>
        </div>
      ))}
    </div>
  );
}
