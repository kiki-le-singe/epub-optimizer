import { uiMessages, type UiKey, type UiLanguage } from "../../src/ui/translations.js";

export type Translate = (key: UiKey, values?: Record<string, string | number>) => string;

/** Message lookup with `{name}` placeholders. */
export function createTranslator(language: UiLanguage): Translate {
  return (key, values = {}) => {
    let text = uiMessages[language][key];
    for (const [name, value] of Object.entries(values))
      text = text.replaceAll("{" + name + "}", String(value));
    return text;
  };
}

/** Binary sizes in KiB, MiB or GiB, with French unit names in French. */
export function formatSize(bytes: number, language: UiLanguage): string {
  const power = bytes >= 1024 ** 3 ? 3 : bytes >= 1024 ** 2 ? 2 : 1;
  const unit = " " + "KMG"[power - 1] + (language === "fr" ? "io" : "iB");
  return (bytes / 1024 ** power).toLocaleString(language, { maximumFractionDigits: 2 }) + unit;
}

/** Size change with its sign: "−50 %" for a smaller file. */
export function formatChange(reductionPercent: number, language: UiLanguage): string {
  return (
    (reductionPercent >= 0 ? "−" : "+") +
    Math.abs(reductionPercent).toLocaleString(language, { maximumFractionDigits: 1 }) +
    " %"
  );
}
