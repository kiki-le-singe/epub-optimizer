import type { ReactNode } from "react";
import { ArrowRight, BadgeCheck, ScanSearch } from "lucide-react";
import { Alert, AlertDescription } from "../ui/alert.js";
import { Badge } from "../ui/badge.js";
import { Button } from "../ui/button.js";
import { Label } from "../ui/label.js";
import { RadioGroup, RadioGroupItem } from "../ui/radio-group.js";
import {
  allowedOptions,
  DEFAULT_PRESET,
  IMAGE_SIZES,
  isAllowed,
  optionsQuery,
  TARGET_SIZES,
  type UiOptions,
} from "../../../src/ui/options.js";
import type { UiLanguage } from "../../../src/ui/translations.js";
import type { Mode, Preset } from "../../lib/api.js";
import type { Translate } from "../../lib/i18n.js";
import { cn } from "../../lib/utils.js";
import { AdvancedOptions } from "./AdvancedOptions.js";
import type { FolderChoices } from "./FolderSettings.js";
import { OptionCheckbox, OptionNumberChoice } from "./OptionControls.js";
import { PanelHeading } from "./PanelHeading.js";

const presets = [
  ["balanced", "balanced", "balancedDescription"],
  ["lossless", "lossless", "losslessDescription"],
  ["author", "author", "authorDescription"],
] as const;

export function OptionsPanel({
  preset,
  setPreset,
  options,
  setOptions,
  reset,
  busy,
  books,
  folder,
  imageConcurrency,
  start,
  language,
  advanced,
  t,
}: {
  preset: Preset;
  setPreset: (preset: Preset) => void;
  options: UiOptions;
  setOptions: (options: UiOptions) => void;
  /** Goes back to the default preset and options. */
  reset: () => void;
  busy: boolean;
  /** Number of selected books; the options apply to all of them. */
  books: number;
  /** What to do with the selected folder: it can only be optimized. */
  folder: FolderChoices["task"] | null;
  /** Images of each book processed at the same time, unless the user chooses. */
  imageConcurrency: number;
  start: (mode: Mode) => void;
  language: UiLanguage;
  /** End of the advanced settings. */
  advanced: ReactNode;
  t: Translate;
}): ReactNode {
  const allowed = (name: keyof UiOptions) => isAllowed(name, preset);
  const change = (changed: Partial<UiOptions>) => setOptions({ ...options, ...changed });
  // Only what the panel shows: an option hidden by the preset has no effect.
  const customized = preset !== DEFAULT_PRESET || optionsQuery(allowedOptions(options, preset));
  return (
    <section className="border-t p-6 sm:p-8 md:border-t-0 md:border-l">
      <PanelHeading number="02">{t("yourPreset")}</PanelHeading>
      <RadioGroup
        aria-label={t("presetLegend")}
        value={preset}
        disabled={busy}
        onValueChange={(value) => setPreset(value as Preset)}
        className="gap-2.5"
      >
        {presets.map(([value, title, description]) => (
          <Label
            key={value}
            htmlFor={"preset-" + value}
            className={cn(
              "flex cursor-pointer items-start gap-3 rounded-lg border p-3.5 transition-colors",
              preset === value && "border-primary bg-accent",
              busy && "cursor-not-allowed opacity-60"
            )}
          >
            <RadioGroupItem id={"preset-" + value} value={value} className="mt-0.5 shrink-0" />
            <span>
              <span className="flex flex-wrap items-center gap-2 text-xs font-semibold">
                {t(title)}
                {value === "balanced" && (
                  <Badge variant="secondary" className="px-1.5 py-0.5 text-[8px] tracking-wide">
                    {t("recommended")}
                  </Badge>
                )}
              </span>
              <span className="mt-1 block text-[11px] leading-relaxed font-normal text-muted-foreground">
                {t(description)}
              </span>
            </span>
          </Label>
        ))}
      </RadioGroup>
      {allowed("imageSize") && (
        <OptionNumberChoice
          id="image-size"
          name="imageSize"
          other={1000}
          otherLabel={t("otherValue")}
          invalid={t("imageSizeInvalid")}
          label={t("imageSizeOption")}
          description={t("imageSizeDescription")}
          choices={IMAGE_SIZES}
          choiceLabel={(value) =>
            t(
              value === undefined
                ? "imageSizeStandard"
                : value
                  ? "imageSizeSmall"
                  : "imageSizeOriginal"
            )
          }
          value={options.imageSize}
          disabled={busy}
          onChange={(imageSize) => change({ imageSize })}
        />
      )}
      {allowed("targetSize") && (
        <OptionNumberChoice
          id="target-size"
          name="targetSize"
          other={20}
          otherLabel={t("otherValue")}
          invalid={t("targetSizeInvalid")}
          label={t("targetSizeOption")}
          description={t("targetSizeDescription")}
          choices={TARGET_SIZES}
          choiceLabel={(value) =>
            value === undefined ? t("targetSizeNone") : t("targetSizeValue", { size: value })
          }
          value={options.targetSize}
          disabled={busy}
          onChange={(targetSize) => change({ targetSize })}
        />
      )}
      <OptionCheckbox
        id="webp"
        label={t("webpOption")}
        description={t(allowed("webp") ? "webpDescription" : "webpUnavailable")}
        checked={options.webp && allowed("webp")}
        disabled={busy || !allowed("webp")}
        onChange={(webp) => change({ webp })}
      />
      {allowed("grayscale") && (
        <OptionCheckbox
          id="grayscale"
          label={t("grayscaleOption")}
          description={t("grayscaleDescription")}
          checked={options.grayscale}
          disabled={busy}
          onChange={(grayscale) => change({ grayscale })}
        />
      )}
      {allowed("png") && (
        <OptionCheckbox
          id="png"
          label={t("pngOption")}
          description={t("pngDescription")}
          checked={options.png}
          disabled={busy}
          onChange={(png) => change({ png })}
        />
      )}
      <OptionCheckbox
        id="cover"
        label={t("coverOption")}
        description={t("coverDescription")}
        checked={options.cover}
        disabled={busy}
        onChange={(cover) => change({ cover })}
      />
      <AdvancedOptions
        preset={preset}
        options={options}
        change={change}
        busy={busy}
        imageConcurrency={imageConcurrency}
        language={language}
        t={t}
      >
        {advanced}
      </AdvancedOptions>
      {preset === "author" && (
        <Alert className="mt-3 border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-200">
          <AlertDescription className="text-xs">{t("authorNote")}</AlertDescription>
        </Alert>
      )}
      {customized && (
        <p className="mt-4 text-[11px] leading-relaxed text-muted-foreground">
          {t("settingsKept")}{" "}
          <button
            id="reset"
            type="button"
            className="text-foreground underline underline-offset-4 disabled:opacity-60"
            disabled={busy}
            onClick={() => {
              reset();
              // This button goes away: keep the keyboard focus in the panel.
              document.getElementById("preset-" + DEFAULT_PRESET)?.focus({ preventScroll: true });
            }}
          >
            {t("settingsReset")}
          </button>
        </p>
      )}
      {/* Always at hand: the settings are longer than a window. A very low window needs its room. */}
      <div className="bottom-0 z-10 -mx-6 mt-5 border-t bg-card px-6 py-3 sm:-mx-8 sm:px-8 [@media(min-height:30rem)]:sticky">
        <Button
          id="start"
          className="h-11 w-full justify-between"
          disabled={busy || !(books || folder)}
          type="submit"
        >
          {folder
            ? t(folder === "watch" ? "watchStart" : "folderStart")
            : books > 1
              ? t("startSeveral", { count: books })
              : t("start")}
          <ArrowRight aria-hidden="true" />
        </Button>
      </div>
      <p className="text-center text-[10px] text-muted-foreground">
        {t(options.warnings ? "warningsNote" : "strictNote")}
      </p>
      <Button
        id="inspect"
        type="button"
        variant="outline"
        className="mt-4 h-10 w-full justify-between"
        disabled={busy || !books}
        onClick={() => {
          start("inspect");
        }}
      >
        {t("inspect")}
        <ScanSearch aria-hidden="true" />
      </Button>
      <Button
        id="validate"
        type="button"
        variant="outline"
        className="mt-2 h-10 w-full justify-between"
        disabled={busy || !books}
        onClick={() => {
          start("validate");
        }}
      >
        {t("validate")}
        <BadgeCheck aria-hidden="true" />
      </Button>
    </section>
  );
}
