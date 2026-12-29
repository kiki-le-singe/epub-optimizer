import type { ReactNode } from "react";
import { FolderOpen } from "lucide-react";
import type { UiLanguage } from "../../../src/ui/translations.js";
import { Button } from "../ui/button.js";
import { Progress } from "../ui/progress.js";
import type { FolderControls, FolderView } from "../../lib/folder.js";
import { formatChange, type Translate } from "../../lib/i18n.js";
import { FolderBooks } from "./FolderBooks.js";
import { FolderPanel } from "./FolderPanel.js";

/** Progress and results of a folder. */
export function FolderCard({
  folder,
  controls,
  language,
  size,
  t,
}: {
  folder: FolderView;
  controls: FolderControls;
  language: UiLanguage;
  size: (bytes: number) => string;
  t: Translate;
}): ReactNode {
  const { books, state } = folder;
  const running = state === "running" || state === "cancelling";
  const optimized = books.filter((book) => book.state === "success" && book.outputBytes);
  const failed = books.filter((book) => book.state === "failed").length;
  const done = books.filter((book) => ["success", "failed"].includes(book.state)).length;
  const before = optimized.reduce((sum, book) => sum + book.bytes, 0);
  const after = optimized.reduce((sum, book) => sum + book.outputBytes!, 0);
  const progress = t("seriesTitle", { done, total: books.length });
  const status =
    state === "cancelling"
      ? t("cancelling")
      : running
        ? t("folderRunning")
        : state === "cancelled"
          ? t("folderCancelled")
          : folder.errorCode
            ? t(folder.errorCode)
            : failed
              ? t("folderFailed", { count: failed })
              : t("folderDone");
  return (
    <FolderPanel
      id="folder"
      kicker={t("folderKicker")}
      title={progress}
      status={status}
      live={!running}
      problem={folder}
      controls={controls}
      t={t}
      action={
        running ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={state === "cancelling"}
            onClick={() => void controls.cancel()}
          >
            {t("folderStop")}
          </Button>
        ) : (
          done > 0 && (
            <Button type="button" size="sm" onClick={() => void controls.reveal()}>
              <FolderOpen aria-hidden="true" />
              {t("folderReveal")}
            </Button>
          )
        )
      }
    >
      <Progress aria-label={progress} value={(done / books.length) * 100} className="mt-6 h-1" />
      <FolderBooks books={books} language={language} size={size} t={t} />
      {optimized.length > 1 && (
        <p id="folder-total" className="mt-4 text-xs font-semibold">
          {t("seriesTotal", {
            before: size(before),
            after: size(after),
            change: formatChange((1 - after / before) * 100, language),
          })}
        </p>
      )}
    </FolderPanel>
  );
}
