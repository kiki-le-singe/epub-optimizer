import type { ReactNode } from "react";
import { ArrowRight, BadgeCheck, ScanSearch } from "lucide-react";
import { Alert, AlertDescription } from "../ui/alert.js";
import { Badge } from "../ui/badge.js";
import { Button } from "../ui/button.js";
import { Label } from "../ui/label.js";
import { RadioGroup, RadioGroupItem } from "../ui/radio-group.js";
import type { Mode, Preset } from "../../lib/api.js";
import type { Translate } from "../../lib/i18n.js";
import { cn } from "../../lib/utils.js";
import { PanelHeading } from "./PanelHeading.js";

const presets = [
  ["balanced", "balanced", "balancedDescription"],
  ["lossless", "lossless", "losslessDescription"],
  ["author", "author", "authorDescription"],
] as const;

export function OptionsPanel({
  preset,
  setPreset,
  webp,
  setWebp,
  cover,
  setCover,
  busy,
  hasFile,
  start,
  t,
}: {
  preset: Preset;
  setPreset: (preset: Preset) => void;
  webp: boolean;
  setWebp: (webp: boolean) => void;
  cover: boolean;
  setCover: (cover: boolean) => void;
  busy: boolean;
  hasFile: boolean;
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
      <label
        htmlFor="webp"
        className={cn(
          "mt-2.5 flex cursor-pointer items-start gap-3 rounded-lg border p-3.5 transition-colors",
          webp && preset !== "lossless" && "border-primary bg-accent",
          (busy || preset === "lossless") && "cursor-not-allowed opacity-60"
        )}
      >
        <input
          id="webp"
          type="checkbox"
          className="mt-0.5 size-4 shrink-0 accent-[var(--primary-text)]"
          checked={webp && preset !== "lossless"}
          disabled={busy || preset === "lossless"}
          aria-labelledby="webp-label"
          aria-describedby="webp-description"
          onChange={(event) => setWebp(event.target.checked)}
        />
        <span>
          <span id="webp-label" className="block text-xs font-semibold">
            {t("webpOption")}
          </span>
          <span
            id="webp-description"
            className="mt-1 block text-[11px] leading-relaxed font-normal text-muted-foreground"
          >
            {t(preset === "lossless" ? "webpUnavailable" : "webpDescription")}
          </span>
        </span>
      </label>
      <label
        htmlFor="cover"
        className={cn(
          "mt-2.5 flex cursor-pointer items-start gap-3 rounded-lg border p-3.5 transition-colors",
          cover && "border-primary bg-accent",
          busy && "cursor-not-allowed opacity-60"
        )}
      >
        <input
          id="cover"
          type="checkbox"
          className="mt-0.5 size-4 shrink-0 accent-[var(--primary-text)]"
          checked={cover}
          disabled={busy}
          aria-labelledby="cover-label"
          aria-describedby="cover-description"
          onChange={(event) => setCover(event.target.checked)}
        />
        <span>
          <span id="cover-label" className="block text-xs font-semibold">
            {t("coverOption")}
          </span>
          <span
            id="cover-description"
            className="mt-1 block text-[11px] leading-relaxed font-normal text-muted-foreground"
          >
            {t("coverDescription")}
          </span>
        </span>
      </label>
      {preset === "author" && (
        <Alert className="mt-3 border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-200">
          <AlertDescription className="text-xs">{t("authorNote")}</AlertDescription>
        </Alert>
      )}
      <Button
        id="start"
        className="mt-5 h-11 w-full justify-between"
        disabled={busy || !hasFile}
        type="submit"
      >
        {t("start")}
        <ArrowRight aria-hidden="true" />
      </Button>
      <p className="mt-2 text-center text-[10px] text-muted-foreground">{t("strictNote")}</p>
      <Button
        id="inspect"
        type="button"
        variant="outline"
        className="mt-4 h-10 w-full justify-between"
        disabled={busy || !hasFile}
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
        disabled={busy || !hasFile}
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
