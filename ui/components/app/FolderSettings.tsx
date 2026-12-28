import type { ReactNode } from "react";
import { MAX_FOLDER_JOBS } from "../../../src/ui/limits.js";
import { Button } from "../ui/button.js";
import { NativeSelect, NativeSelectOption } from "../ui/native-select.js";
import type { FolderControls, FolderView } from "../../lib/folder.js";
import type { Translate } from "../../lib/i18n.js";
import { OptionCheckbox, OptionField } from "./OptionControls.js";

export interface FolderChoices {
  /** Books processed at the same time. */
  jobs: number;
  /** Accept to replace earlier results. */
  replace: boolean;
}

/** Where the results of a folder go, and how it is processed. */
export function FolderSettings({
  folder,
  controls,
  choices,
  setChoices,
  busy,
  t,
}: {
  folder: FolderView;
  controls: FolderControls;
  choices: FolderChoices;
  setChoices: (choices: FolderChoices) => void;
  busy: boolean;
  t: Translate;
}): ReactNode {
  return (
    <div id="folder-settings" className="mt-4">
      <div className="flex items-center justify-between gap-3 rounded-lg border p-3.5">
        <div className="min-w-0">
          <p className="text-xs font-semibold">{t("folderOutput")}</p>
          <p id="folder-output" className="mt-1 text-[11px] break-all text-muted-foreground">
            {folder.output}
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy}
          aria-describedby="folder-output"
          onClick={() => void controls.choose("output")}
        >
          {t("folderChange")}
        </Button>
      </div>
      {folder.replaces && !busy && (
        <OptionCheckbox
          id="folder-replace"
          label={t("folderReplace")}
          description={t("folderReplaceDescription")}
          checked={choices.replace}
          disabled={busy}
          onChange={(replace) => setChoices({ ...choices, replace })}
        />
      )}
      <OptionField
        id="folder-jobs"
        label={t("folderJobs")}
        description={t("folderJobsDescription")}
        disabled={busy}
      >
        <NativeSelect
          id="folder-jobs"
          size="sm"
          className="text-xs"
          aria-describedby="folder-jobs-description"
          value={choices.jobs}
          disabled={busy}
          onChange={(event) => setChoices({ ...choices, jobs: Number(event.target.value) })}
        >
          {Array.from({ length: MAX_FOLDER_JOBS }, (_, index) => (
            <NativeSelectOption key={index} value={index + 1}>
              {index + 1}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </OptionField>
    </div>
  );
}
