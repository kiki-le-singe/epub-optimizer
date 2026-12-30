import { useRef, useState, type ReactNode } from "react";
import { allowedOptions, type UiOptions } from "../../../src/ui/options.js";
import {
  MAX_SETTINGS_FILE,
  readSettingsFile,
  SETTINGS_FILE,
  writeSettingsFile,
} from "../../../src/ui/settings-file.js";
import type { Preset } from "../../lib/api.js";
import type { Translate } from "../../lib/i18n.js";
import { Button } from "../ui/button.js";
import { OptionField } from "./OptionControls.js";

/** Saves the settings in a file that --config also reads, and loads them back. */
export function SettingsFile({
  preset,
  options,
  load,
  canKeepFiles,
  busy,
  t,
}: {
  preset: Preset;
  options: UiOptions;
  load: (preset: Preset, options: UiOptions) => void;
  /** Whether the page can keep the working files. */
  canKeepFiles: boolean;
  busy: boolean;
  t: Translate;
}): ReactNode {
  const input = useRef<HTMLInputElement>(null);
  /** Settings of the last file that had no use here; null when it was not a settings file. */
  const [unused, setUnused] = useState<string[] | null>();
  const save = () => {
    const text = writeSettingsFile(preset, allowedOptions(options, preset));
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([text], { type: "application/json" }));
    link.download = SETTINGS_FILE;
    link.click();
    // The download reads the address after this click.
    setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
    setUnused(undefined);
  };
  const read = async (file: File | undefined) => {
    if (!file) return;
    const text = file.size <= MAX_SETTINGS_FILE ? await file.text().catch(() => "") : "";
    const found = readSettingsFile(text, canKeepFiles);
    setUnused(found?.unused ?? null);
    if (found) load(found.preset, found.options);
  };
  return (
    <OptionField
      id="settings-file"
      label={t("settingsFileOption")}
      description={
        unused === undefined
          ? t("settingsFileDescription")
          : unused === null
            ? t("settingsFileInvalid")
            : unused.length
              ? t("settingsFileUnused", { names: unused.join(", ") })
              : t("settingsFileLoaded")
      }
      status={unused === undefined ? undefined : unused === null ? "error" : "success"}
      disabled={busy}
      group
    >
      <input
        ref={input}
        id="settings-file"
        type="file"
        accept=".json,application/json"
        className="sr-only"
        tabIndex={-1}
        aria-labelledby="settings-file-label"
        disabled={busy}
        aria-describedby="settings-file-description"
        onChange={(event) => {
          void read(event.target.files?.[0]);
          // The same file can be chosen again after a correction.
          event.target.value = "";
        }}
      />
      <Button
        id="settings-save"
        type="button"
        variant="outline"
        size="sm"
        disabled={busy}
        aria-describedby="settings-file-description"
        onClick={save}
      >
        {t("settingsFileSave")}
      </Button>
      <Button
        id="settings-load"
        type="button"
        variant="outline"
        size="sm"
        disabled={busy}
        aria-describedby="settings-file-description"
        onClick={() => input.current?.click()}
      >
        {t("settingsFileLoad")}
      </Button>
    </OptionField>
  );
}
