import type { ReactNode } from "react";
import type { Translate } from "../../lib/i18n.js";

export function Hero({ t }: { t: Translate }): ReactNode {
  return (
    <section className="mb-8">
      <p className="mb-4 text-[10px] font-bold tracking-[.2em] text-primary-text">{t("eyebrow")}</p>
      <h1 className="mb-5 text-[clamp(40px,4.6vw,62px)] leading-[1.08] font-semibold tracking-[-.045em]">
        {t("hero1")}
        <br />
        {t("hero2")}
        <em className="font-serif font-normal text-primary-text">{t("heroBook")}</em>
      </h1>
      <p className="max-w-[500px] text-base leading-relaxed text-muted-foreground">{t("lede")}</p>
      <div className="mt-6 flex flex-wrap gap-x-6 gap-y-2 text-xs text-muted-foreground">
        {(["original", "validated", "noAccount"] as const).map((key) => (
          <span key={key}>{t(key)}</span>
        ))}
      </div>
    </section>
  );
}

export function Footer({ folder, t }: { folder: boolean; t: Translate }): ReactNode {
  return (
    <footer className="mt-8 grid gap-2 border-t pt-6 text-[11px] sm:grid-cols-[1fr_auto]">
      <strong className="font-semibold">{t("footerTitle")}</strong>
      <span className="text-[10px] text-muted-foreground sm:col-start-2 sm:row-span-2">
        {t("footerBrand")}
      </span>
      <p className="max-w-3xl text-[10px] leading-relaxed text-muted-foreground sm:row-start-2">
        {t(folder ? "footerFolder" : "footerBody")}
      </p>
    </footer>
  );
}
