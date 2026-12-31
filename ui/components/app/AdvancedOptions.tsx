import { useRef, useState, type ReactNode } from "react";
import {
  ADVANCED,
  allowedOptions,
  DEFAULT_MINUTES,
  deviceOf,
  IMAGE_SIZES,
  isAllowed,
  LABEL_LANGUAGES,
  MAX_AUTHOR_CONFIG,
  NO_OPTIONS,
  NUMBERS,
  restoreOptions,
  type DecisionName,
  type NumberName,
  type UiOptions,
} from "../../../src/ui/options.js";
import type { UiKey, UiLanguage } from "../../../src/ui/translations.js";
import { Button } from "../ui/button.js";
import { NativeSelect, NativeSelectOption } from "../ui/native-select.js";
import type { Preset } from "../../lib/api.js";
import type { Translate } from "../../lib/i18n.js";
import { NumberInput, OptionCheckbox, OptionField, OptionNumberChoice } from "./OptionControls.js";

/** Values used by the optimizer when a field is empty. */
const DEFAULTS = {
  jpgQuality: 70,
  pngQuality: 60,
  minSsim: 0.85,
  minutes: DEFAULT_MINUTES,
} as const satisfies Partial<Record<NumberName, number>>;

/** The settings of the command line that most books do not need, closed by default. */
export function AdvancedOptions({
  preset,
  options,
  change,
  busy,
  imageConcurrency,
  language,
  children,
  t,
}: {
  preset: Preset;
  options: UiOptions;
  change: (changed: Partial<UiOptions>) => void;
  busy: boolean;
  /** Images processed at the same time when the field is empty. */
  imageConcurrency: number;
  language: UiLanguage;
  /** Settings that do not only depend on the options. */
  children: ReactNode;
  t: Translate;
}): ReactNode {
  const [refused, setRefused] = useState(false);
  const configInput = useRef<HTMLInputElement>(null);
  const allowed = (name: keyof UiOptions) => isAllowed(name, preset);
  const used = allowedOptions(options, preset);
  // The choice of a device is shown above: only other image settings count here.
  const counted = [
    ...(deviceOf(options) ? [] : (["imageSize", "grayscale"] as const)),
    ...ADVANCED,
  ];
  const changed = counted.filter((name) => used[name] !== NO_OPTIONS[name]).length;
  const defaults = { ...DEFAULTS, concurrency: imageConcurrency };
  const number = (name: keyof typeof defaults, label: UiKey, description: UiKey, invalid: UiKey) =>
    allowed(name) && (
      <OptionField
        id={name}
        label={t(label)}
        description={t(description, { value: defaults[name].toLocaleString(language) })}
        disabled={busy}
      >
        <NumberInput
          id={name}
          range={NUMBERS[name]}
          value={options[name]}
          placeholder={defaults[name]}
          invalid={t(invalid)}
          disabled={busy}
          onChange={(value) => change({ [name]: value })}
        />
      </OptionField>
    );
  const decision = (name: DecisionName, label: UiKey, description: UiKey) =>
    allowed(name) && (
      <OptionField id={name} label={t(label)} description={t(description)} disabled={busy}>
        <NativeSelect
          id={name}
          size="sm"
          className="text-xs"
          aria-describedby={name + "-description"}
          value={options[name] === undefined ? "" : options[name] ? "yes" : "no"}
          disabled={busy}
          onChange={({ target: { value } }) =>
            change({ [name]: value === "" ? undefined : value === "yes" })
          }
        >
          <NativeSelectOption value="">{t("followsPreset")}</NativeSelectOption>
          <NativeSelectOption value="yes">{t("yes")}</NativeSelectOption>
          <NativeSelectOption value="no">{t("no")}</NativeSelectOption>
        </NativeSelect>
      </OptionField>
    );
  const checkbox = (
    name: "grayscale" | "fonts" | "repair" | "warnings",
    label: UiKey,
    description: UiKey
  ): ReactNode =>
    allowed(name) && (
      <OptionCheckbox
        id={name}
        label={t(label)}
        description={t(description)}
        checked={options[name]}
        disabled={busy}
        onChange={(checked) => change({ [name]: checked })}
      />
    );
  const chooseConfig = async (file: File | undefined) => {
    if (!file) return;
    const text = file.size <= MAX_AUTHOR_CONFIG ? await file.text().catch(() => "") : "";
    const { authorConfig } = restoreOptions({ authorConfig: text });
    setRefused(authorConfig === undefined);
    if (authorConfig !== undefined) change({ authorConfig });
  };
  return (
    <details id="advanced" className="mt-2.5 rounded-lg border">
      <summary className="cursor-pointer px-3.5 py-3 text-xs font-semibold">
        {t("advancedSettings")}
        {changed > 0 && <span className="ml-1.5 text-primary-text">({changed})</span>}
      </summary>
      <div className="px-3.5 pb-3.5">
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
        {checkbox("grayscale", "grayscaleOption", "grayscaleDescription")}
        {number("jpgQuality", "jpgQualityOption", "jpgQualityDescription", "qualityInvalid")}
        {number("pngQuality", "pngQualityOption", "pngQualityDescription", "pngQualityInvalid")}
        {number("minSsim", "minSsimOption", "minSsimDescription", "minSsimInvalid")}
        {decision("convertPng", "convertPngOption", "convertPngDescription")}
        {allowed("background") && options.convertPng !== false && (
          <OptionField
            id="background"
            label={t("backgroundOption")}
            description={t("backgroundDescription")}
            disabled={busy}
          >
            <input
              id="background"
              type="checkbox"
              className="size-4 accent-[var(--primary-text)]"
              checked={options.background !== undefined}
              disabled={busy}
              aria-describedby="background-description"
              onChange={(event) =>
                change({ background: event.target.checked ? "#ffffff" : undefined })
              }
            />
            {options.background !== undefined && (
              <input
                id="background-color"
                type="color"
                className="h-8 w-14 rounded-md border bg-background p-1"
                aria-label={t("backgroundColor")}
                value={options.background}
                disabled={busy}
                onChange={(event) => change({ background: event.target.value.toLowerCase() })}
              />
            )}
          </OptionField>
        )}
        {checkbox("fonts", "fontsOption", "fontsDescription")}
        {checkbox("repair", "repairOption", "repairDescription")}
        {decision("lazyLoading", "lazyLoadingOption", "lazyLoadingDescription")}
        {allowed("labels") && (
          <OptionField
            id="labels"
            label={t("labelsOption")}
            description={t("labelsDescription")}
            disabled={busy}
          >
            <NativeSelect
              id="labels"
              size="sm"
              className="text-xs"
              aria-describedby="labels-description"
              value={options.labels ?? LABEL_LANGUAGES[0]}
              disabled={busy}
              onChange={({ target: { value } }) =>
                change({
                  // The first language is the default of the optimizer.
                  labels: LABEL_LANGUAGES.slice(1).find((language) => language === value),
                })
              }
            >
              <NativeSelectOption value="fr">Français</NativeSelectOption>
              <NativeSelectOption value="en">English</NativeSelectOption>
            </NativeSelect>
          </OptionField>
        )}
        {allowed("authorConfig") && (
          <OptionField
            id="author-config"
            label={t("authorConfigOption")}
            description={t(refused ? "authorConfigInvalid" : "authorConfigDescription")}
            status={refused ? "error" : undefined}
            disabled={busy}
          >
            <input
              ref={configInput}
              id="author-config"
              type="file"
              accept=".json,application/json"
              className="sr-only"
              tabIndex={-1}
              disabled={busy}
              aria-describedby="author-config-description"
              onChange={(event) => {
                void chooseConfig(event.target.files?.[0]);
                // The same file can be chosen again after a correction.
                event.target.value = "";
              }}
            />
            {options.authorConfig === undefined ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy}
                aria-describedby="author-config-description"
                onClick={() => configInput.current?.click()}
              >
                {t("authorConfigChoose")}
              </Button>
            ) : (
              <>
                <span className="text-xs text-primary-text">✓ {t("authorConfigReady")}</span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  onClick={() => change({ authorConfig: undefined })}
                >
                  {t("authorConfigRemove")}
                </Button>
              </>
            )}
          </OptionField>
        )}
        {number("concurrency", "concurrencyOption", "concurrencyDescription", "concurrencyInvalid")}
        {number("minutes", "minutesOption", "minutesDescription", "minutesInvalid")}
        {checkbox("warnings", "warningsOption", "warningsDescription")}
        {children}
      </div>
    </details>
  );
}
