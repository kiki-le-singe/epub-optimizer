import type { ReactNode } from "react";
import { ArrowDown } from "lucide-react";
import type { UiLanguage } from "../../../src/ui/translations.js";
import { Button } from "../ui/button.js";
import { Card, CardContent } from "../ui/card.js";
import { Progress } from "../ui/progress.js";
import type { Job } from "../../lib/api.js";
import { formatChange, type Translate } from "../../lib/i18n.js";
import { isActive, resultTitleKey, stageKey } from "../../lib/job.js";
import { cn } from "../../lib/utils.js";

/** Every book of a series: finished and active jobs first, then the files still waiting. */
export function SeriesCard({
  jobs,
  waiting,
  uploading,
  running,
  busy,
  stopping,
  stop,
  shown,
  show,
  language,
  size,
  t,
}: {
  jobs: Job[];
  /** While `uploading`, the first waiting file is the one being copied. */
  waiting: File[];
  uploading: boolean;
  /** The waiting files are still going to be processed. */
  running: boolean;
  busy: boolean;
  stopping: boolean;
  stop: () => void;
  /** Id of the job detailed below the list. */
  shown: string | undefined;
  show: (id: string) => void;
  language: UiLanguage;
  size: (bytes: number) => string;
  t: Translate;
}): ReactNode {
  const done = jobs.filter((job) => !isActive(job)).length;
  const total = jobs.length + waiting.length;
  const summaries = jobs.flatMap((job) =>
    job.state === "success" && job.summary ? [job.summary] : []
  );
  const before = summaries.reduce((sum, item) => sum + item.inputBytes, 0);
  const after = summaries.reduce((sum, item) => sum + item.outputBytes, 0);
  const status = (job: Job) =>
    isActive(job)
      ? t(stageKey(job, false))
      : job.state === "success" && job.summary
        ? `${size(job.summary.inputBytes)} → ${size(job.summary.outputBytes)} (${formatChange(job.summary.reductionPercent, language)})`
        : t(resultTitleKey(job, false));
  return (
    <Card id="series" className="mt-6 rounded-2xl">
      <CardContent className="p-6 sm:p-8">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <p className="mb-1 text-[9px] tracking-widest text-primary-text">{t("seriesKicker")}</p>
            <h2 className="text-xl font-semibold tracking-tight">
              {t("seriesTitle", { done, total })}
            </h2>
            <p className="mt-1 text-xs text-muted-foreground">
              {t(busy ? "seriesRunning" : "seriesDone")}
            </p>
          </div>
          {busy && (
            <Button type="button" variant="outline" size="sm" disabled={stopping} onClick={stop}>
              {t("seriesStop")}
            </Button>
          )}
        </div>
        <Progress
          aria-label={t("seriesTitle", { done, total })}
          value={(done / total) * 100}
          className="mt-6 h-1"
        />
        <ul className="mt-5 divide-y rounded-lg border">
          {jobs.map((job) => (
            <li
              key={job.id}
              className={cn(
                "flex items-center gap-3 pr-3 first:rounded-t-lg last:rounded-b-lg",
                shown === job.id && "bg-accent"
              )}
            >
              <button
                type="button"
                aria-current={shown === job.id}
                className="min-w-0 flex-1 cursor-pointer px-3.5 py-3 text-left"
                onClick={() => show(job.id)}
              >
                <span className="block text-xs font-semibold break-all">{job.name}</span>
                <span
                  className={cn(
                    "mt-0.5 block text-[11px] text-muted-foreground",
                    job.state === "failed" && "text-destructive"
                  )}
                >
                  {status(job)}
                </span>
              </button>
              {job.state === "success" && job.summary && (
                <Button asChild variant="outline" size="sm">
                  <a
                    href={"/api/jobs/" + job.id + "/download"}
                    aria-label={t("downloadBook", { name: job.name })}
                  >
                    <ArrowDown aria-hidden="true" />
                  </a>
                </Button>
              )}
            </li>
          ))}
          {waiting.map((file, index) => (
            <li key={`${index}-${file.name}`} className="px-3.5 py-3">
              <span className="block text-xs font-semibold break-all">{file.name}</span>
              <span className="mt-0.5 block text-[11px] text-muted-foreground">
                {t(
                  uploading && index === 0 ? "uploading" : running ? "bookWaiting" : "bookSkipped"
                )}
              </span>
            </li>
          ))}
        </ul>
        {summaries.length > 1 && (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
            <p id="series-total" className="text-xs font-semibold">
              {t("seriesTotal", {
                before: size(before),
                after: size(after),
                change: formatChange((1 - after / before) * 100, language),
              })}
            </p>
            {/* Only once the series is over, so that no book is missing from the archive. */}
            {!busy && (
              <Button asChild size="sm">
                <a id="download-all" href="/api/jobs/download">
                  {t("downloadAll", { count: summaries.length })}
                  <ArrowDown aria-hidden="true" />
                </a>
              </Button>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
