import type { ReactNode } from "react";
import { ArrowDown, ShieldCheck } from "lucide-react";
import type { UiLanguage } from "../../../src/ui/translations.js";
import { Alert, AlertDescription } from "../ui/alert.js";
import { Button } from "../ui/button.js";
import { Card, CardContent } from "../ui/card.js";
import { Progress } from "../ui/progress.js";
import type { Job } from "../../lib/api.js";
import { formatChange, type Translate } from "../../lib/i18n.js";
import { resultTitleKey, stageKey } from "../../lib/job.js";
import { cn } from "../../lib/utils.js";
import { DiagnosisPanel } from "./DiagnosisPanel.js";
import { ImageComparison } from "./ImageComparison.js";
import { AdaptationNote } from "./AdaptationNote.js";
import { ImageQualityNote } from "./ImageQualityNote.js";
import { Metrics } from "./Metrics.js";
import { TargetNote } from "./TargetNote.js";
import { WebpRetry } from "./WebpRetry.js";

export function ResultCard({
  job,
  fileName,
  uploading,
  uploadPercent,
  busy,
  cancelling,
  cancel,
  retryWebp,
  locked,
  language,
  size,
  t,
}: {
  job: Job | null;
  fileName: string | undefined;
  uploading: boolean;
  uploadPercent: number;
  busy: boolean;
  cancelling: boolean;
  /** Absent when the job belongs to a series, which has its own stop button. */
  cancel?: () => void;
  retryWebp: (job: Job) => void;
  /** A book is being processed, maybe not this one. */
  locked: boolean;
  language: UiLanguage;
  size: (bytes: number) => string;
  t: Translate;
}): ReactNode {
  const inspecting = job?.mode === "inspect";
  const validating = job?.mode === "validate";
  const resultTitle = resultTitleKey(job, uploading);
  const stage = stageKey(job, uploading);
  return (
    <Card id="result" className="mt-6 rounded-2xl" aria-live="polite">
      <CardContent className="p-6 sm:p-8">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <p className="mb-1 text-[9px] tracking-widest break-all text-primary-text">
              {t(
                busy
                  ? "processingKicker"
                  : inspecting
                    ? "diagnosisKicker"
                    : validating
                      ? "validationKicker"
                      : "resultKicker"
              )}{" "}
              · {uploading ? fileName : job?.name}
            </p>
            <h2 className="text-xl font-semibold tracking-tight">{t(resultTitle)}</h2>
            <p className="mt-1 text-xs text-muted-foreground">{t(stage)}</p>
          </div>
          {cancel && job && ["running", "cancelling"].includes(job.state) && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={cancelling || job.state === "cancelling"}
              onClick={() => {
                cancel();
              }}
            >
              {t("cancel")}
            </Button>
          )}
        </div>
        {busy && (
          <Progress
            aria-label={t("progressLabel")}
            value={uploading ? uploadPercent : undefined}
            className={cn("mt-6 h-1", !uploading && "indeterminate")}
          />
        )}
        {job?.state === "success" && job.summary && (
          <>
            <Metrics
              id="metrics"
              t={t}
              highlightLast={job.summary.reductionPercent > 0}
              values={[
                ["before", size(job.summary.inputBytes)],
                ["after", size(job.summary.outputBytes)],
                ["change", formatChange(job.summary.reductionPercent, language)],
              ]}
            />
            <p className="rounded-md bg-accent px-3 py-2 text-[11px] text-foreground">
              <ShieldCheck className="mr-2 inline size-3.5 text-primary-text" aria-hidden="true" />
              {job.summary.warnings > 0
                ? t("validationWarnings", { count: job.summary.warnings.toLocaleString(language) })
                : t("validation")}
            </p>
            <TargetNote
              summary={job.summary}
              canBeLighter={job.webpRetry === "available"}
              language={language}
              t={t}
            />
            {job.webpRetry && (
              <WebpRetry
                state={job.webpRetry}
                disabled={locked}
                retry={() => {
                  retryWebp(job);
                }}
                t={t}
              />
            )}
            {job.summary.adaptations && (
              <AdaptationNote adaptations={job.summary.adaptations} t={t} />
            )}
            {job.summary.images && (
              <ImageQualityNote images={job.summary.images} t={t} language={language} />
            )}
            {job.comparisons && (
              <ImageComparison
                key={job.id}
                jobId={job.id}
                comparisons={job.comparisons}
                t={t}
                language={language}
                size={size}
              />
            )}
          </>
        )}
        {validating && job?.validation && (
          <Metrics
            id="validation"
            t={t}
            values={[
              [
                "errorsCount",
                (job.validation.fatals + job.validation.errors).toLocaleString(language),
              ],
              ["warningsCount", job.validation.warnings.toLocaleString(language)],
              ["archiveSize", size(job.validation.bytes)],
            ]}
          />
        )}
        {inspecting && job?.state === "success" && job.diagnosis && (
          <DiagnosisPanel diagnosis={job.diagnosis} t={t} size={size} language={language} />
        )}
        {(job?.errorCode || job?.error) && (
          <Alert variant="destructive" className="mt-4">
            <AlertDescription className="whitespace-pre-wrap break-words">
              {[job.errorCode ? t(job.errorCode) : "", job.error].filter(Boolean).join("\n\n")}
            </AlertDescription>
          </Alert>
        )}
        {job && (
          <div className="mt-5 flex flex-wrap items-center gap-5">
            {job.state === "success" && job.mode !== "inspect" && job.mode !== "validate" && (
              <Button asChild>
                <a id="download" href={"/api/jobs/" + job.id + "/download"}>
                  {t("download")}
                  <ArrowDown aria-hidden="true" />
                </a>
              </Button>
            )}
            {(["html", "json"] as const).map(
              (kind) =>
                job.reports?.[kind] && (
                  <a
                    key={kind}
                    id={kind + "-report"}
                    href={"/api/jobs/" + job.id + "/" + kind}
                    className="text-xs text-muted-foreground underline underline-offset-4"
                  >
                    {t(kind === "html" ? "htmlReport" : "jsonReport")}
                  </a>
                )
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
