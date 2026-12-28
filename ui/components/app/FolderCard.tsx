import type { ReactNode } from "react";
import { FolderOpen } from "lucide-react";
import type { FolderBook } from "../../../src/ui/folder.js";
import type { UiKey, UiLanguage } from "../../../src/ui/translations.js";
import { Button } from "../ui/button.js";
import { Card, CardContent } from "../ui/card.js";
import { Progress } from "../ui/progress.js";
import type { FolderControls, FolderView } from "../../lib/folder.js";
import { formatChange, type Translate } from "../../lib/i18n.js";
import { cn } from "../../lib/utils.js";

const states = {
  waiting: "bookWaiting",
  running: "processing",
  failed: "failedTitle",
  skipped: "bookSkipped",
} as const satisfies Partial<Record<FolderBook["state"], UiKey>>;

/** Progress and results of a folder: every book, whether it is finished or not. */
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
  const change = (from: number, to: number) => formatChange((1 - to / from) * 100, language);
  const progress = t("seriesTitle", { done, total: books.length });
  const status = (book: FolderBook) =>
    book.state === "success"
      ? book.outputBytes
        ? `${size(book.bytes)} → ${size(book.outputBytes)} (${change(book.bytes, book.outputBytes)})`
        : t("readyTitle")
      : t(states[book.state]);
  return (
    <Card id="folder" className="mt-6 rounded-2xl">
      <CardContent className="p-6 sm:p-8">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <p className="mb-1 text-[9px] tracking-widest text-primary-text">{t("folderKicker")}</p>
            <h2 className="text-xl font-semibold tracking-tight">{progress}</h2>
            <p className="mt-1 text-xs text-muted-foreground" role={running ? undefined : "status"}>
              {state === "cancelling"
                ? t("cancelling")
                : running
                  ? t("folderRunning")
                  : state === "cancelled"
                    ? t("folderCancelled")
                    : folder.errorCode
                      ? t(folder.errorCode)
                      : failed
                        ? t("folderFailed", { count: failed })
                        : t("folderDone")}
            </p>
            {folder.error && (
              <p className="mt-2 text-xs break-words whitespace-pre-wrap text-destructive">
                {folder.error}
              </p>
            )}
          </div>
          {running ? (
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
          )}
        </div>
        <Progress aria-label={progress} value={(done / books.length) * 100} className="mt-6 h-1" />
        <ul className="mt-5 max-h-96 divide-y overflow-y-auto rounded-lg border">
          {books.map((book) => (
            <li key={book.name} className="px-3.5 py-3">
              <span className="block text-xs font-semibold break-all">{book.name}</span>
              <span
                className={cn(
                  "mt-0.5 block text-[11px] text-muted-foreground",
                  book.state === "failed" && "text-destructive"
                )}
              >
                {status(book)}
              </span>
              {(book.errorCode || book.error) && (
                <span className="mt-0.5 block text-[11px] break-words whitespace-pre-wrap text-muted-foreground">
                  {book.errorCode ? t(book.errorCode) : book.error}
                </span>
              )}
            </li>
          ))}
        </ul>
        {optimized.length > 1 && (
          <p id="folder-total" className="mt-4 text-xs font-semibold">
            {t("seriesTotal", {
              before: size(before),
              after: size(after),
              change: change(before, after),
            })}
          </p>
        )}
      </CardContent>
    </Card>
  );
}
