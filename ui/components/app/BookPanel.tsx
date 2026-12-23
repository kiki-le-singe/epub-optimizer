import { useRef, type ReactNode } from "react";
import { ArrowUpRight, ShieldCheck, Upload } from "lucide-react";
import { Button } from "../ui/button.js";
import { MAX_BOOKS } from "../../../src/ui/limits.js";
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
  size,
  t,
}: {
  files: File[];
  busy: boolean;
  dragging: boolean;
  setDragging: (dragging: boolean) => void;
  selectFiles: (files: FileList | File[]) => void;
  maxUpload: number;
  size: (bytes: number) => string;
  t: Translate;
}): ReactNode {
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
          {files.length > 1
            ? t("selectedBooks", { count: files.length })
            : (files[0]?.name ?? t("dropTitle"))}
        </strong>
        <p className="mt-1 text-xs text-muted-foreground">
          {files.length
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
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="mt-5 mb-3 gap-5"
          disabled={busy}
          onClick={() => fileInput.current?.click()}
        >
          {t("choose")}
          <ArrowUpRight aria-hidden="true" />
        </Button>
        <small className="text-[10px] text-muted-foreground">
          {t("limit", { count: MAX_BOOKS, limit: Math.floor(maxUpload / 1048576) })}
        </small>
      </div>
      <p className="mt-4 flex items-start gap-2 text-[11px] leading-relaxed text-muted-foreground">
        <ShieldCheck className="mt-0.5 size-3 shrink-0 text-primary-text" aria-hidden="true" />
        {t("privacy")}
      </p>
    </section>
  );
}
