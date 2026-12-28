import { useRef, type ReactNode } from "react";
import { ArrowUpRight, FolderOpen, ShieldCheck, Upload } from "lucide-react";
import { Button } from "../ui/button.js";
import { MAX_BOOKS } from "../../../src/ui/limits.js";
import type { FolderControls } from "../../lib/folder.js";
import type { Translate } from "../../lib/i18n.js";
import { cn } from "../../lib/utils.js";
import { PanelHeading } from "./PanelHeading.js";

export function BookPanel({
  files,
  busy,
  dragging,
  setDragging,
  selectFiles,
  maxUpload,
  folders,
  chooseFolder,
  size,
  t,
  children,
}: {
  files: File[];
  busy: boolean;
  dragging: boolean;
  setDragging: (dragging: boolean) => void;
  selectFiles: (files: FileList | File[]) => void;
  maxUpload: number;
  folders: FolderControls;
  chooseFolder: () => void;
  size: (bytes: number) => string;
  t: Translate;
  /** Settings of the chosen folder. */
  children?: ReactNode;
}): ReactNode {
  const { folder } = folders;
  const fileInput = useRef<HTMLInputElement>(null);
  return (
    <section className="p-6 sm:p-8">
      <PanelHeading number="01">{t("yourBook")}</PanelHeading>
      <div
        id="drop"
        className={cn(
          "upload-zone flex min-h-[266px] flex-col items-center justify-center rounded-xl border border-dashed px-4 py-6 text-center transition-colors focus-within:outline-2 focus-within:outline-offset-4 focus-within:outline-ring",
          dragging && "border-primary bg-accent",
          busy && "opacity-60"
        )}
        onDragOver={(event) => {
          event.preventDefault();
          if (!busy) setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(event) => {
          event.preventDefault();
          setDragging(false);
          selectFiles(event.dataTransfer.files);
        }}
      >
        <Upload
          className="mb-5 size-12 rounded-2xl border border-primary/20 p-3 text-primary-text"
          aria-hidden="true"
        />
        <strong id="file-title" className="max-w-full text-base font-semibold break-all">
          {folder
            ? folder.input
            : files.length > 1
              ? t("selectedBooks", { count: files.length })
              : (files[0]?.name ?? t("dropTitle"))}
        </strong>
        <p className="mt-1 text-xs text-muted-foreground">
          {folder
            ? t("folderBooks", {
                count: folder.books.length,
                size: size(folder.books.reduce((sum, book) => sum + book.bytes, 0)),
              })
            : files.length
              ? t("readyFile", { size: size(files.reduce((sum, file) => sum + file.size, 0)) })
              : t("dropDescription")}
        </p>
        {files.length > 1 && (
          <ul className="mt-3 max-h-28 w-full overflow-y-auto text-[11px] break-all">
            {files.map((file, index) => (
              <li key={`${index}-${file.name}`}>{file.name}</li>
            ))}
          </ul>
        )}
        <input
          ref={fileInput}
          id="file"
          type="file"
          multiple
          className="sr-only"
          disabled={busy}
          accept=".epub,application/epub+zip"
          aria-label={t("choose")}
          onChange={(event) => {
            if (event.target.files) selectFiles(event.target.files);
            event.target.value = "";
          }}
        />
        <div className="mt-5 mb-3 flex flex-wrap justify-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="gap-5"
            disabled={busy}
            onClick={() => fileInput.current?.click()}
          >
            {t("choose")}
            <ArrowUpRight aria-hidden="true" />
          </Button>
          {folders.available && (
            <Button
              id="choose-folder"
              type="button"
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={chooseFolder}
            >
              {t("chooseFolder")}
              <FolderOpen aria-hidden="true" />
            </Button>
          )}
          {folder && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => void folders.forget()}
            >
              {t("folderRemove")}
            </Button>
          )}
        </div>
        {!folder && (
          <small className="text-[10px] text-muted-foreground">
            {t("limit", { count: MAX_BOOKS, limit: size(maxUpload) })}
          </small>
        )}
      </div>
      <p className="mt-4 flex items-start gap-2 text-[11px] leading-relaxed text-muted-foreground">
        <ShieldCheck className="mt-0.5 size-3 shrink-0 text-primary-text" aria-hidden="true" />
        {t("privacy")}
      </p>
      {children}
    </section>
  );
}
