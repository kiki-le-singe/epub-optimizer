import type { ReactNode } from "react";
import { ArrowRight, BadgeCheck, ScanSearch } from "lucide-react";
import { Alert, AlertDescription } from "../ui/alert.js";
import { Badge } from "../ui/badge.js";
import { Button } from "../ui/button.js";
import { Label } from "../ui/label.js";
import { NativeSelect, NativeSelectOption } from "../ui/native-select.js";
import { RadioGroup, RadioGroupItem } from "../ui/radio-group.js";
import { IMAGE_SIZES, type ImageSize } from "../../../src/ui/limits.js";
import type { Mode, Preset } from "../../lib/api.js";
import type { Translate } from "../../lib/i18n.js";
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

export function OptionsPanel({
  preset,
  setPreset,
  webp,
  setWebp,
  cover,
  setCover,
  png,
  setPng,
  imageSize,
  setImageSize,
  busy,
  books,
  start,
  t,
}: {
  preset: Preset;
  setPreset: (preset: Preset) => void;
  webp: boolean;
  setWebp: (webp: boolean) => void;
  cover: boolean;
  setCover: (cover: boolean) => void;
  png: boolean;
  setPng: (png: boolean) => void;
  imageSize: ImageSize | undefined;
  setImageSize: (imageSize: ImageSize | undefined) => void;
  busy: boolean;
  /** Number of selected books; the options apply to all of them. */
  books: number;
  start: (mode: Mode) => void;
  t: Translate;
}): ReactNode {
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
      {preset !== "lossless" && (
        <div className={cn("mt-2.5 rounded-lg border p-3.5", busy && "opacity-60")}>
          <Label htmlFor="image-size" className="mb-2 block text-xs font-semibold">
            {t("imageSizeOption")}
          </Label>
          <NativeSelect
            id="image-size"
            size="sm"
            className="text-xs"
            aria-describedby="image-size-description"
            value={imageSize ?? ""}
            disabled={busy}
            onChange={(event) =>
              setImageSize(IMAGE_SIZES.find((value) => String(value) === event.target.value))
            }
          >
            <NativeSelectOption value="">{t("imageSizeStandard")}</NativeSelectOption>
            {IMAGE_SIZES.map((value) => (
              <NativeSelectOption key={value} value={value}>
                {t(value ? "imageSizeSmall" : "imageSizeOriginal")}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <p
            id="image-size-description"
            className="mt-2 text-[11px] leading-relaxed text-muted-foreground"
          >
            {t("imageSizeDescription")}
          </p>
        </div>
      )}
      <OptionCheckbox
        id="webp"
        label={t("webpOption")}
        description={t(preset === "lossless" ? "webpUnavailable" : "webpDescription")}
        checked={webp && preset !== "lossless"}
        disabled={busy || preset === "lossless"}
        onChange={setWebp}
      />
      {preset === "lossless" && (
        <OptionCheckbox
          id="png"
          label={t("pngOption")}
          description={t("pngDescription")}
          checked={png}
          disabled={busy}
          onChange={setPng}
        />
      )}
      <OptionCheckbox
        id="cover"
        label={t("coverOption")}
        description={t("coverDescription")}
        checked={cover}
        disabled={busy}
        onChange={setCover}
      />
      {preset === "author" && (
        <Alert className="mt-3 border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-200">
          <AlertDescription className="text-xs">{t("authorNote")}</AlertDescription>
        </Alert>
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
