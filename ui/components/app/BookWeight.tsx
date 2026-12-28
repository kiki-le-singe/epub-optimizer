import type { ReactNode } from "react";
import type { UiKey } from "../../../src/ui/translations.js";
import type { Diagnosis } from "../../lib/api.js";
import type { Translate } from "../../lib/i18n.js";

type Weight = NonNullable<Diagnosis["weight"]>;

const LABELS: Record<Weight["categories"][number]["category"], UiKey> = {
  images: "weightImages",
  fonts: "weightFonts",
  media: "weightMedia",
  text: "weightText",
  styles: "weightStyles",
  scripts: "weightScripts",
  other: "weightOther",
};

/** Shows where the bytes of a book go: by type of file, then its heaviest files. */
export function BookWeight({
  weight,
  archiveBytes,
  t,
  size,
  language,
}: {
  weight: Weight;
  archiveBytes: number;
  t: Translate;
  size: (bytes: number) => string;
  language: string;
}): ReactNode {
  const share = (bytes: number) => {
    const percent = (bytes / archiveBytes) * 100;
    const tiny = bytes > 0 && percent < 0.1;
    return (
      (tiny ? "< " : "") +
      (tiny ? 0.1 : percent).toLocaleString(language, { maximumFractionDigits: 1 }) +
      " %"
    );
  };
  return (
    <section id="weight" className="mb-6 grid gap-6 sm:grid-cols-2">
      <div>
        <h3 className="mb-2 text-xs font-semibold tracking-tight">{t("weightHeading")}</h3>
        <table className="w-full text-xs">
          <thead className="sr-only">
            <tr>
              <th scope="col">{t("weightType")}</th>
              <th scope="col">{t("weightShare")}</th>
              <th scope="col">{t("weightSize")}</th>
            </tr>
          </thead>
          <tbody>
            {weight.categories.map(({ category, bytes }) => (
              <tr key={category}>
                <th scope="row" className="w-px py-1 pr-3 text-left font-normal whitespace-nowrap">
                  {t(LABELS[category])}
                </th>
                <td className="py-1">
                  <div className="flex items-center gap-2">
                    {/* The value next to the bar says the same thing. */}
                    <span aria-hidden="true" className="h-2 flex-1">
                      <span
                        className="block h-full min-w-px rounded-r-[4px] bg-primary-text"
                        style={{ width: (bytes / archiveBytes) * 100 + "%" }}
                      />
                    </span>
                    <span className="w-14 text-right whitespace-nowrap tabular-nums">
                      {share(bytes)}
                    </span>
                  </div>
                </td>
                <td className="w-px py-1 pl-3 text-right whitespace-nowrap text-muted-foreground tabular-nums">
                  {size(bytes)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {weight.largest.length > 0 && (
        <div>
          <h3 className="mb-2 text-xs font-semibold tracking-tight">{t("heaviestHeading")}</h3>
          <ol className="text-xs">
            {weight.largest.map(({ name, bytes }, index) => (
              <li key={index} className="flex items-baseline justify-between gap-3 py-1">
                <bdi className="min-w-0 break-all">{name}</bdi>
                <span className="whitespace-nowrap text-muted-foreground tabular-nums">
                  {size(bytes)}
                </span>
              </li>
            ))}
          </ol>
        </div>
      )}
    </section>
  );
}
