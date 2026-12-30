import { useEffect, useState, type ReactNode } from "react";
import { isInRange, NUMBERS, type NumberName, type NumberRange } from "../../../src/ui/options.js";
import { Label } from "../ui/label.js";
import { NativeSelect, NativeSelectOption } from "../ui/native-select.js";
import { cn } from "../../lib/utils.js";

export function OptionCheckbox({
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

/** A titled control with its explanation. */
export function OptionField({
  id,
  label,
  description,
  status,
  disabled,
  group = false,
  children,
}: {
  id: string;
  label: string;
  description: string;
  /** The description tells what became of the last choice. */
  status?: "success" | "error";
  disabled: boolean;
  /** Several buttons rather than one control. */
  group?: boolean;
  children: ReactNode;
}): ReactNode {
  return (
    <div
      role={group ? "group" : undefined}
      aria-labelledby={group ? id + "-label" : undefined}
      className={cn("mt-2.5 rounded-lg border p-3.5", disabled && "opacity-60")}
    >
      {group ? (
        <p id={id + "-label"} className="mb-2 text-xs font-semibold">
          {label}
        </p>
      ) : (
        <Label htmlFor={id} className="mb-2 block text-xs font-semibold">
          {label}
        </Label>
      )}
      <div className="flex flex-wrap items-center gap-2">{children}</div>
      <p
        id={id + "-description"}
        role={status === "error" ? "alert" : status && "status"}
        className={cn(
          "mt-2 text-[11px] leading-relaxed",
          status === "error"
            ? "text-destructive"
            : status
              ? "text-primary-text"
              : "text-muted-foreground"
        )}
      >
        {description}
      </p>
    </div>
  );
}

/**
 * Number typed by the user. A value outside the range is never kept: the browser explains it when
 * the form is sent, and leaving the field restores the last valid one.
 */
export function NumberInput({
  id,
  range,
  value,
  placeholder,
  label,
  invalid,
  disabled,
  onChange,
}: {
  id: string;
  range: NumberRange;
  value: number | undefined;
  /** Value used when the field is empty; without it, the field cannot be left empty. */
  placeholder?: number;
  /** Name of the field, when it has no visible title of its own. */
  label?: string;
  /** Explains the accepted values. */
  invalid: string;
  disabled: boolean;
  onChange: (value: number | undefined) => void;
}): ReactNode {
  const [draft, setDraft] = useState(String(value ?? ""));
  useEffect(() => setDraft(String(value ?? "")), [value]);
  const read = (text: string): number | undefined | "invalid" => {
    if (!text) return placeholder === undefined ? "invalid" : undefined;
    return isInRange(range, Number(text)) ? Number(text) : "invalid";
  };
  return (
    <input
      id={id}
      type="number"
      inputMode={range.decimals ? "decimal" : "numeric"}
      step="any"
      className="h-8 w-28 rounded-md border bg-background px-2.5 text-xs invalid:border-destructive disabled:cursor-not-allowed"
      aria-label={label}
      aria-describedby={id + "-description"}
      placeholder={placeholder === undefined ? undefined : String(placeholder)}
      value={draft}
      disabled={disabled}
      ref={(input) => input?.setCustomValidity(read(draft) === "invalid" ? invalid : "")}
      onChange={(event) => {
        setDraft(event.target.value);
        const next = read(event.target.value);
        if (next !== "invalid" && !event.target.validity.badInput) onChange(next);
      }}
      onBlur={() => setDraft(String(value ?? ""))}
    />
  );
}

/** Suggested numbers, after a first choice that sets no value, or any other number. */
export function OptionNumberChoice({
  id,
  name,
  label,
  description,
  choices,
  choiceLabel,
  other,
  otherLabel,
  invalid,
  value,
  disabled,
  onChange,
}: {
  id: string;
  name: NumberName;
  label: string;
  description: string;
  choices: readonly number[];
  choiceLabel: (value: number | undefined) => string;
  /** Starting value when the user wants another number. */
  other: number;
  otherLabel: string;
  invalid: string;
  value: number | undefined;
  disabled: boolean;
  onChange: (value: number | undefined) => void;
}): ReactNode {
  const isOther = value !== undefined && !choices.includes(value);
  // Typing one of the suggested numbers must not remove the field.
  const [typing, setTyping] = useState(false);
  const showsField = value !== undefined && (isOther || typing);
  return (
    <OptionField id={id} label={label} description={description} disabled={disabled}>
      <NativeSelect
        id={id}
        size="sm"
        className="text-xs"
        aria-describedby={id + "-description"}
        value={showsField ? "other" : (value ?? "")}
        disabled={disabled}
        onChange={(event) => {
          const chosen = event.target.value;
          setTyping(chosen === "other");
          onChange(
            chosen === "other" ? other : choices.find((choice) => String(choice) === chosen)
          );
        }}
      >
        <NativeSelectOption value="">{choiceLabel(undefined)}</NativeSelectOption>
        {choices.map((choice) => (
          <NativeSelectOption key={choice} value={choice}>
            {choiceLabel(choice)}
          </NativeSelectOption>
        ))}
        <NativeSelectOption value="other">{otherLabel}</NativeSelectOption>
      </NativeSelect>
      {showsField && (
        <NumberInput
          id={id + "-value"}
          range={NUMBERS[name]}
          label={label}
          value={value}
          invalid={invalid}
          disabled={disabled}
          onChange={onChange}
        />
      )}
    </OptionField>
  );
}
