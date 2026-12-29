import type { ReactNode } from "react";
import type { FolderBook } from "../../../src/ui/folder-types.js";
import type { UiKey, UiLanguage } from "../../../src/ui/translations.js";
import { formatChange, type Translate } from "../../lib/i18n.js";
import { cn } from "../../lib/utils.js";
import { Button } from "../ui/button.js";

const states = {
  waiting: "bookWaiting",
  running: "processing",
  success: "readyTitle",
  failed: "failedTitle",
  skipped: "bookSkipped",
  known: "bookKnown",
} as const satisfies Record<FolderBook["state"], UiKey>;

/** Every book of a folder, whether it is finished or not. */
export function FolderBooks({
  books,
  reveal,
  language,
  size,
  t,
}: {
  books: FolderBook[];
  /** Shows the results of a book, when each one has its own folder. */
  reveal?: (name: string) => void;
  language: UiLanguage;
  size: (bytes: number) => string;
  t: Translate;
}): ReactNode {
  const status = ({ state, bytes, outputBytes }: FolderBook) =>
    state === "success" && outputBytes
      ? `${size(bytes)} → ${size(outputBytes)} (${formatChange((1 - outputBytes / bytes) * 100, language)})`
      : t(states[state]);
  return (
    <ul className="mt-5 max-h-96 divide-y overflow-y-auto rounded-lg border">
      {books.map((book) => (
        <li key={book.name} className="flex items-center justify-between gap-3 px-3.5 py-3">
          <div className="min-w-0">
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
          </div>
          {reveal && ["success", "known"].includes(book.state) && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              aria-label={t("bookRevealLabel", { name: book.name })}
              onClick={() => reveal(book.name)}
            >
              {t("bookReveal")}
            </Button>
          )}
        </li>
      ))}
    </ul>
  );
}
