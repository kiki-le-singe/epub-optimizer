import { expect, it } from "vitest";
import { languages } from "../src/ui/translations.js";
import { fill, textsFor, type DesktopTexts } from "./texts.js";

const placeholders = (text: string) => (text.match(/\{\w+\}/g) ?? []).sort();

it.each(languages)("has every text in %s, with the same values to fill in", (language) => {
  const english = textsFor("en");
  const texts = textsFor(language);
  if (language !== "en") expect(texts).not.toBe(english);
  for (const key of Object.keys(english) as Array<keyof DesktopTexts>) {
    expect(texts[key].trim(), key).not.toBe("");
    expect(placeholders(texts[key]), key).toEqual(placeholders(english[key]));
  }
});

it("accepts regional languages and falls back to English", () => {
  expect(textsFor("fr-CA")).toBe(textsFor("fr"));
  expect(textsFor("DE")).toBe(textsFor("de"));
  for (const unknown of ["pt-BR", "", "constructor"])
    expect(textsFor(unknown)).toBe(textsFor("en"));
});

it("fills in the known values only", () => {
  expect(fill("{version} replaces {current}", { version: "2", current: "1" })).toBe("2 replaces 1");
  expect(fill("{other}", {})).toBe("{other}");
});
