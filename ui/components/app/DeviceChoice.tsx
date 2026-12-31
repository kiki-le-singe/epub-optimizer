import type { ReactNode } from "react";
import { BookOpen, Layers, Smartphone, Tablet } from "lucide-react";
import { DEVICES, deviceOf, type Device, type UiOptions } from "../../../src/ui/options.js";
import type { UiKey } from "../../../src/ui/translations.js";
import type { Translate } from "../../lib/i18n.js";
import { cn } from "../../lib/utils.js";
import { Label } from "../ui/label.js";
import { RadioGroup, RadioGroupItem } from "../ui/radio-group.js";

const devices = [
  ["any", Layers, "deviceAny", "deviceAnyDescription"],
  ["reader", BookOpen, "deviceReader", "deviceReaderDescription"],
  ["phone", Smartphone, "devicePhone", "devicePhoneDescription"],
  ["tablet", Tablet, "deviceTablet", "deviceTabletDescription"],
] as const satisfies ReadonlyArray<readonly [Device, unknown, UiKey, UiKey]>;

/** Sets the size and the colors of the images from the device used to read. */
export function DeviceChoice({
  options,
  change,
  busy,
  t,
}: {
  options: UiOptions;
  change: (changed: Partial<UiOptions>) => void;
  busy: boolean;
  t: Translate;
}): ReactNode {
  const device = deviceOf(options);
  const description = devices.find(([name]) => name === device)?.[3] ?? "deviceCustomDescription";
  return (
    <div className="mt-5">
      <p id="device-label" className="mb-2 text-xs font-semibold">
        {t("deviceLegend")}
      </p>
      <RadioGroup
        aria-labelledby="device-label"
        aria-describedby="device-description"
        // Settings of the user's own match no device.
        value={device ?? ""}
        disabled={busy}
        onValueChange={(value) => change(DEVICES[value as Device])}
        className="grid-cols-2 gap-2"
      >
        {devices.map(([name, Icon, label]) => (
          <Label
            key={name}
            htmlFor={"device-" + name}
            className={cn(
              "flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2.5 text-xs leading-snug transition-colors",
              device === name && "border-primary bg-accent",
              busy && "cursor-not-allowed opacity-60"
            )}
          >
            <RadioGroupItem id={"device-" + name} value={name} className="shrink-0" />
            <span className="min-w-0 flex-1">{t(label)}</span>
            {/* The names need all the room of a narrow panel. */}
            <Icon
              aria-hidden="true"
              className="size-4 shrink-0 text-muted-foreground max-lg:hidden"
            />
          </Label>
        ))}
      </RadioGroup>
      <p
        id="device-description"
        aria-live="polite"
        className="mt-2 text-[11px] leading-relaxed text-muted-foreground"
      >
        {t(description)}
      </p>
    </div>
  );
}
