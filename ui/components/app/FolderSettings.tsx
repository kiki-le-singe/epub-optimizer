import type { ReactNode } from "react";
import { KEPT_VERSIONS, MAX_FOLDER_JOBS, SETTLE_SECONDS } from "../../../src/ui/limits.js";
import { Button } from "../ui/button.js";
import { Label } from "../ui/label.js";
import { NativeSelect, NativeSelectOption } from "../ui/native-select.js";
import { RadioGroup, RadioGroupItem } from "../ui/radio-group.js";
import type { FolderControls, FolderView } from "../../lib/folder.js";
import type { Translate } from "../../lib/i18n.js";
import { cn } from "../../lib/utils.js";
import { NumberInput, OptionCheckbox, OptionField } from "./OptionControls.js";

export interface FolderChoices {
  /** Process the books once, or watch the folder for new ones. */
  task: "once" | "watch";
  /** Books processed at the same time. */
  jobs: number;
  /** Accept to replace earlier results. */
  replace: boolean;
  /** Seconds without any change before a watched book is processed. */
  settle: number;
  /** Versions of each watched book that the cleanup keeps. */
  keep: number;
}
export const FOLDER_CHOICES: FolderChoices = {
  ...{ task: "once", jobs: 1, replace: false },
  ...{ settle: SETTLE_SECONDS.usual, keep: KEPT_VERSIONS.usual },
};

const tasks = [
  ["once", "folderOnce", "folderOnceDescription"],
  ["watch", "folderWatch", "folderWatchDescription"],
] as const;

/** What to do with a folder, and where its results go. */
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
  const change = (changed: Partial<FolderChoices>) => setChoices({ ...choices, ...changed });
  const watch = choices.task === "watch";
  return (
    <div id="folder-settings" className="mt-4">
      <RadioGroup
        aria-label={t("folderTask")}
        value={choices.task}
        disabled={busy}
        onValueChange={(task) => change({ task: task as FolderChoices["task"] })}
        className="mb-2.5 gap-2.5"
      >
        {tasks.map(([value, title, description]) => (
          <Label
            key={value}
            htmlFor={"task-" + value}
            className={cn(
              "flex cursor-pointer items-start gap-3 rounded-lg border p-3.5 transition-colors",
              choices.task === value && "border-primary bg-accent",
              busy && "cursor-not-allowed opacity-60"
            )}
          >
            <RadioGroupItem id={"task-" + value} value={value} className="mt-0.5 shrink-0" />
            <span>
              <span className="block text-xs font-semibold">{t(title)}</span>
              <span className="mt-1 block text-[11px] leading-relaxed font-normal text-muted-foreground">
                {t(description)}
              </span>
            </span>
          </Label>
        ))}
      </RadioGroup>
      <div className="flex items-center justify-between gap-3 rounded-lg border p-3.5">
        <div className="min-w-0">
          <p className="text-xs font-semibold">{t("folderOutput")}</p>
          <p id="folder-output" className="mt-1 text-[11px] break-all text-muted-foreground">
            {watch ? folder.watchOutput : folder.output}
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy}
          aria-describedby="folder-output"
          onClick={() => void controls.choose(watch ? "watch" : "output")}
        >
          {t("folderChange")}
        </Button>
      </div>
      {watch ? (
        <>
          <OptionField
            id="watch-settle"
            label={t("watchSettle")}
            description={t("watchSettleDescription")}
            disabled={busy}
          >
            <NumberInput
              id="watch-settle"
              range={SETTLE_SECONDS}
              value={choices.settle}
              invalid={t("watchSettleInvalid")}
              disabled={busy}
              onChange={(settle) => change({ settle: settle ?? SETTLE_SECONDS.usual })}
            />
          </OptionField>
          <OptionField
            id="storage-keep"
            label={t("storageTitle")}
            description={t("storageDescription")}
            disabled={busy}
          >
            <span className="text-[11px]" aria-hidden="true">
              {t("storageKeep")}
            </span>
            <NumberInput
              id="storage-keep"
              label={t("storageKeep")}
              range={KEPT_VERSIONS}
              value={choices.keep}
              invalid={t("storageKeepInvalid")}
              disabled={busy}
              onChange={(keep) => change({ keep: keep ?? KEPT_VERSIONS.usual })}
            />
            <Button
              id="storage-search"
              type="button"
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => void controls.findVersions(choices.keep)}
            >
              {t("storageSearch")}
            </Button>
          </OptionField>
        </>
      ) : (
        <>
          {folder.replaces && !busy && (
            <OptionCheckbox
              id="folder-replace"
              label={t("folderReplace")}
              description={t("folderReplaceDescription")}
              checked={choices.replace}
              disabled={busy}
              onChange={(replace) => change({ replace })}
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
              onChange={(event) => change({ jobs: Number(event.target.value) })}
            >
              {Array.from({ length: MAX_FOLDER_JOBS }, (_, index) => (
                <NativeSelectOption key={index} value={index + 1}>
                  {index + 1}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </OptionField>
        </>
      )}
    </div>
  );
}
