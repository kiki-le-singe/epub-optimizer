import type { ReactNode } from "react";
import type { Job } from "../../lib/api.js";
import type { Translate } from "../../lib/i18n.js";
import { Button } from "../ui/button.js";

/** Offers a lighter version with WebP images, or says why it did not replace the result. */
export function WebpRetry({
  state,
  disabled,
  retry,
  t,
}: {
  state: NonNullable<Job["webpRetry"]>;
  /** Another book is being processed. */
  disabled: boolean;
  retry: () => void;
  t: Translate;
}): ReactNode {
  if (state !== "available")
    return (
      <p id="webp-retry" className="mt-3 text-[11px] text-muted-foreground">
        {t(state === "heavier" ? "webpRetryHeavier" : "webpRetryFailed")}
      </p>
    );
  return (
    <div id="webp-retry" className="mt-3 rounded-md border px-3 py-3">
      <p id="webp-retry-note" className="text-[11px] text-muted-foreground">
        {t("webpRetryNote")}
      </p>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="mt-3"
        aria-describedby="webp-retry-note"
        disabled={disabled}
        onClick={retry}
      >
        {t("webpRetry")}
      </Button>
    </div>
  );
}
