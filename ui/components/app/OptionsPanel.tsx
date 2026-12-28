import type { ReactNode } from "react";
import { ArrowRight, BadgeCheck, ScanSearch } from "lucide-react";
import { Alert, AlertDescription } from "../ui/alert.js";
import { Badge } from "../ui/badge.js";
import { Button } from "../ui/button.js";
import { Label } from "../ui/label.js";
import { NativeSelect, NativeSelectOption } from "../ui/native-select.js";
import { RadioGroup, RadioGroupItem } from "../ui/radio-group.js";
import {
  allowedOptions,
  IMAGE_SIZES,
  isAllowed,
  optionsQuery,
  TARGET_SIZES,
  type UiOptions,
} from "../../../src/ui/options.js";
import type { Mode, Preset } from "../../lib/api.js";
import type { Translate } from "../../lib/i18n.js";
import { DEFAULT_PRESET } from "../../lib/preferences.js";
import { cn } from "../../lib/utils.js";
import { PanelHeading } from "./PanelHeading.js";

const presets = [
  ["balanced", "balanced", "balancedDescription"],
  ["lossless", "lossless", "losslessDescription"],
  ["author", "author", "authorDescription"],
] as const;

function OptionCheckbox({
  id,
  label,
  description,
  checked,
  disabled,
  onChange,
}: {
  id: string;
  label: string;
  description: string;
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}): ReactNode {
  return (
    <label
      htmlFor={id}
      className={cn(
        "mt-2.5 flex cursor-pointer items-start gap-3 rounded-lg border p-3.5 transition-colors",
        checked && "border-primary bg-accent",
        disabled && "cursor-not-allowed opacity-60"
      )}
    >
      <input
        id={id}
        type="checkbox"
        className="mt-0.5 size-4 shrink-0 accent-[var(--primary-text)]"
        checked={checked}
        disabled={disabled}
        aria-labelledby={id + "-label"}
        aria-describedby={id + "-description"}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span>
        <span id={id + "-label"} className="block text-xs font-semibold">
          {label}
        </span>
        <span
          id={id + "-description"}
          className="mt-1 block text-[11px] leading-relaxed font-normal text-muted-foreground"
        >
          {description}
        </span>
      </span>
    </label>
  );
}

/** A list of numbers, after a first choice that sets no value. */
function OptionSelect<T extends number>({
  id,
  label,
  description,
  choices,
  choiceLabel,
  value,
  disabled,
  onChange,
}: {
  id: string;
  label: string;
  description: string;
  choices: readonly T[];
  choiceLabel: (value: T | undefined) => string;
  value: T | undefined;
  disabled: boolean;
  onChange: (value: T | undefined) => void;
}): ReactNode {
  return (
    <div className={cn("mt-2.5 rounded-lg border p-3.5", disabled && "opacity-60")}>
      <Label htmlFor={id} className="mb-2 block text-xs font-semibold">
        {label}
      </Label>
      <NativeSelect
        id={id}
        size="sm"
        className="text-xs"
        aria-describedby={id + "-description"}
        value={value ?? ""}
        disabled={disabled}
        onChange={(event) =>
          onChange(choices.find((choice) => String(choice) === event.target.value))
        }
      >
        <NativeSelectOption value="">{choiceLabel(undefined)}</NativeSelectOption>
        {choices.map((choice) => (
          <NativeSelectOption key={choice} value={choice}>
            {choiceLabel(choice)}
          </NativeSelectOption>
        ))}
      </NativeSelect>
      <p
        id={id + "-description"}
        className="mt-2 text-[11px] leading-relaxed text-muted-foreground"
      >
        {description}
      </p>
    </div>
  );
}

export function OptionsPanel({
  preset,
  setPreset,
  options,
  setOptions,
  reset,
  busy,
  books,
  start,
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
  start: (mode: Mode) => void;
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
        <OptionSelect
          id="image-size"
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
        <OptionSelect
          id="target-size"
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
      <Button
        id="start"
        className="mt-5 h-11 w-full justify-between"
        disabled={busy || !books}
        type="submit"
      >
        {books > 1 ? t("startSeveral", { count: books }) : t("start")}
        <ArrowRight aria-hidden="true" />
      </Button>
      <p className="mt-2 text-center text-[10px] text-muted-foreground">{t("strictNote")}</p>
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
