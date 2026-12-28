import type { ReactNode } from "react";
import { FolderOpen } from "lucide-react";
import type { WatchView } from "../../../src/ui/folder-types.js";
import type { UiLanguage } from "../../../src/ui/translations.js";
import { Button } from "../ui/button.js";
import type { FolderControls } from "../../lib/folder.js";
import type { Translate } from "../../lib/i18n.js";
import { FolderBooks } from "./FolderBooks.js";
import { FolderPanel } from "./FolderPanel.js";

/** A watched folder: the last books, and the way to stop. */
export function WatchCard({
  watch,
  controls,
  language,
  size,
  t,
}: {
  watch: WatchView;
  controls: FolderControls;
  language: UiLanguage;
  size: (bytes: number) => string;
  t: Translate;
}): ReactNode {
  const { state, books, total } = watch;
  const running = state === "running" || state === "stopping";
  return (
    <FolderPanel
      id="watch"
      kicker={t("watchKicker")}
      title={t(running ? "watchRunning" : "watchStopped")}
      status={
        state === "stopping"
          ? t("cancelling")
          : running
            ? t("watchRunningDescription")
            : t(watch.errorCode ?? "watchStoppedDescription")
      }
      live
      problem={watch}
      controls={controls}
      t={t}
      action={
        <div className="flex shrink-0 flex-wrap justify-end gap-2">
          {books.length > 0 && (
            <Button
              type="button"
              variant={running ? "outline" : "default"}
              size="sm"
              onClick={() => void controls.revealWatched()}
            >
              <FolderOpen aria-hidden="true" />
              {t("folderReveal")}
            </Button>
          )}
          {running && (
            <Button
              id="watch-stop"
              type="button"
              variant="outline"
              size="sm"
              disabled={state === "stopping"}
              onClick={() => void controls.cancel()}
            >
              {t("folderStop")}
            </Button>
          )}
        </div>
      }
    >
      {books.length > 0 && (
        <>
          <FolderBooks
            books={books}
            reveal={(name) => void controls.revealWatched(name)}
            language={language}
            size={size}
            t={t}
          />
          <p id="watch-total" className="mt-4 text-xs font-semibold">
            {t("watchTotal", { count: total })}
          </p>
          <p className="mt-1 text-[11px] text-muted-foreground">{t("watchList")}</p>
        </>
      )}
    </FolderPanel>
  );
}
