import type { ReactNode } from "react";
import { Trash2 } from "lucide-react";
import type { StorageView } from "../../../src/ui/folder-types.js";
import { Button } from "../ui/button.js";
import type { FolderControls } from "../../lib/folder.js";
import type { Translate } from "../../lib/i18n.js";
import { FolderPanel } from "./FolderPanel.js";

/** Old versions of the watched books: what would be deleted, then what was. */
export function StorageCard({
  storage,
  controls,
  size,
  t,
}: {
  storage: StorageView;
  controls: FolderControls;
  size: (bytes: number) => string;
  t: Translate;
}): ReactNode {
  const { state, keep, books, versions, bytes, untouched, removed, errorCode } = storage;
  const found = state === "ready" && versions > 0;
  const title =
    state === "searching"
      ? t("storageSearching")
      : state === "removing"
        ? t("storageRemoving")
        : state === "failed"
          ? t("storageTitle")
          : found
            ? t("storageFound", { count: versions })
            : t("storageNone");
  const status = errorCode
    ? t(errorCode)
    : removed
      ? t("storageRemoved", { count: removed.versions, size: size(removed.bytes) })
      : found
        ? t("storageFoundDescription", { keep })
        : "";
  return (
    <FolderPanel
      id="storage"
      kicker={t("storageKicker")}
      title={title}
      status={status}
      live
      problem={storage}
      controls={controls}
      t={t}
      action={
        state === "searching" && (
          <Button type="button" variant="outline" size="sm" onClick={() => void controls.cancel()}>
            {t("folderStop")}
          </Button>
        )
      }
    >
      {books.length > 0 && (
        <ul className="mt-5 max-h-96 divide-y overflow-y-auto rounded-lg border">
          {books.map((book, index) => (
            <li key={index} className="px-3.5 py-3">
              <span className="block text-xs font-semibold break-all">{book.name}</span>
              <span className="mt-0.5 block text-[11px] text-muted-foreground">
                {t("storageBook", { count: book.versions, size: size(book.bytes) })}
              </span>
            </li>
          ))}
        </ul>
      )}
      {state === "ready" && untouched > 0 && (
        <p className="mt-4 text-[11px] text-muted-foreground">
          {t("storageUntouched", { count: untouched })}
        </p>
      )}
      {found && (
        <Button
          id="storage-remove"
          type="button"
          variant="destructive"
          size="sm"
          className="mt-4"
          disabled={controls.busy}
          onClick={() => void controls.removeVersions()}
        >
          <Trash2 aria-hidden="true" />
          {t("storageRemove", { size: size(bytes) })}
        </Button>
      )}
    </FolderPanel>
  );
}
