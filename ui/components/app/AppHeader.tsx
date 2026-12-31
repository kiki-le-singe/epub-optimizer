import type { ReactNode } from "react";
import { BookOpen } from "lucide-react";
import { languages, type UiKey, type UiLanguage } from "../../../src/ui/translations.js";
import { Label } from "../ui/label.js";
import { NativeSelect, NativeSelectOption } from "../ui/native-select.js";
import type { Theme } from "../../lib/preferences.js";
import type { Translate } from "../../lib/i18n.js";

const languageNames = {
  fr: "Français",
  en: "English",
  it: "Italiano",
  es: "Español",
  de: "Deutsch",
};
const themeLabels: Record<Theme, UiKey> = {
  system: "system",
  "light-green": "lightGreen",
  "light-blue": "lightBlue",
  "dark-green": "darkGreen",
  "dark-blue": "darkBlue",
};

export function AppHeader({
  language,
  setLanguage,
  theme,
  setTheme,
  t,
}: {
  language: UiLanguage;
  setLanguage: (language: UiLanguage) => void;
  theme: Theme;
  setTheme: (theme: Theme) => void;
  t: Translate;
}): ReactNode {
  return (
    <header className="mx-auto flex max-w-[1192px] flex-wrap items-center justify-between gap-x-5 gap-y-3 border-b px-5 py-3 sm:px-8">
      <a
        href="/"
        aria-label={t("title")}
        className="flex items-center gap-3 text-[17px] font-medium tracking-tight text-primary-text"
      >
        <span className="rounded-xl bg-primary p-2 text-primary-foreground">
          <BookOpen className="size-5" aria-hidden="true" />
        </span>
        <span>
          EPUB <strong>Optimizer</strong>
        </span>
      </a>
      <div className="flex w-full items-center justify-between gap-4 sm:w-auto sm:gap-6">
        <span className="hidden items-center gap-2 text-xs text-muted-foreground min-[420px]:flex">
          <i className="size-1.5 rounded-full bg-primary ring-4 ring-primary/10" />
          {t("localBadge")}
        </span>
        <div className="space-y-1">
          <Label htmlFor="language" className="text-[10px] text-muted-foreground">
            {t("language")}
          </Label>
          <NativeSelect
            id="language"
            value={language}
            size="sm"
            className="min-w-24 text-xs"
            onChange={(event) => setLanguage(event.target.value as UiLanguage)}
          >
            {languages.map((value) => (
              <NativeSelectOption key={value} value={value}>
                {languageNames[value]}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
        <div className="space-y-1">
          <Label htmlFor="theme" className="text-[10px] text-muted-foreground">
            {t("theme")}
          </Label>
          <NativeSelect
            id="theme"
            value={theme}
            size="sm"
            className="min-w-32 text-xs"
            onChange={(event) => setTheme(event.target.value as Theme)}
          >
            {Object.entries(themeLabels).map(([value, key]) => (
              <NativeSelectOption key={value} value={value}>
                {t(key)}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
      </div>
    </header>
  );
}
