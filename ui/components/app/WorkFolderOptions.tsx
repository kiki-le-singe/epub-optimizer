import type { ReactNode } from "react";
import { Button } from "../ui/button.js";
import type { Translate } from "../../lib/i18n.js";
import type { WorkFolderControls } from "../../lib/work-folder.js";
import { OptionCheckbox, OptionField } from "./OptionControls.js";

/** Where the books are processed, and whether their working files stay there. */
export function WorkFolderOptions({
  controls,
  keepFiles,
  setKeepFiles,
  busy,
  t,
}: {
  controls: WorkFolderControls;
  keepFiles: boolean;
  setKeepFiles: (keep: boolean) => void;
  busy: boolean;
  t: Translate;
}): ReactNode {
  const { path, lost } = controls;
  const button = (id: string, label: string, action: () => Promise<void>) => (
    <Button
      id={id}
      type="button"
      variant="outline"
      size="sm"
      disabled={busy}
      aria-describedby="work-folder-description"
      onClick={() => void action()}
    >
      {label}
    </Button>
  );
  return (
    <>
      <OptionField
        id="work-folder"
        label={t("workFolderOption")}
        description={lost ? t("workFolderMissing", { folder: lost }) : t("workFolderDescription")}
        status={lost ? "error" : undefined}
        disabled={busy}
        group
      >
        {path && (
          <p id="work-folder-path" className="w-full text-[11px] break-all">
            {path}
          </p>
        )}
        {button("work-folder-choose", t("workFolderChoose"), controls.choose)}
        {path && button("work-folder-reveal", t("workFolderReveal"), controls.reveal)}
        {(path || lost) && button("work-folder-reset", t("workFolderReset"), controls.reset)}
      </OptionField>
      <OptionCheckbox
        id="keep-files"
        label={t("keepFilesOption")}
        description={t(path ? "keepFilesDescription" : "keepFilesUnavailable")}
        checked={keepFiles}
        disabled={busy || !path}
        onChange={setKeepFiles}
      />
    </>
  );
}
