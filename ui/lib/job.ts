import type { UiKey } from "../../src/ui/translations.js";
import type { Job } from "./api.js";

// Keys match the "=== Stage ===" headers printed by src/optimization.ts.
export const stages: Record<string, UiKey> = {
  "Optimize EPUB": "stageContent",
  "Reduce Images Further": "stageReduce",
  "Try Larger Images": "stageEnlarge",
  "Validate Text Preservation": "stageText",
  "Validate Content Integrity": "stageIntegrity",
  "Create Candidate EPUB": "stagePackage",
  "Validate Candidate EPUB": "stageValidate",
  "Publish Validated EPUB": "stageDownload",
  Cleanup: "stageCleanup",
};
export const isActive = (job: Job | null): boolean =>
  !!job && ["uploading", "running", "cancelling"].includes(job.state);

/** Title of the result card for the current upload or job. */
export function resultTitleKey(job: Job | null, uploading: boolean): UiKey {
  const inspecting = job?.mode === "inspect";
  if (!uploading && job?.mode === "validate")
    return job.state === "success"
      ? "validTitle"
      : job.state === "failed"
        ? "invalidTitle"
        : job.state === "cancelled"
          ? "cancelledTitle"
          : "validating";
  return uploading
    ? "uploading"
    : job?.state === "success"
      ? inspecting
        ? "analysisTitle"
        : "readyTitle"
      : job?.state === "failed"
        ? inspecting
          ? "analysisFailedTitle"
          : "failedTitle"
        : job?.state === "cancelled"
          ? "cancelledTitle"
          : inspecting
            ? "analyzing"
            : "processing";
}

/** Description line of the result card: the pipeline stage or the final outcome. */
export function stageKey(job: Job | null, uploading: boolean): UiKey {
  const inspecting = job?.mode === "inspect";
  if (!uploading && job?.mode === "validate")
    return job.state === "running"
      ? "validatingDescription"
      : job.state === "success"
        ? "validDescription"
        : job.state === "failed"
          ? job.validation
            ? "invalidDescription"
            : "failedDescription"
          : job.state === "cancelling"
            ? "cancelling"
            : "anotherBook";
  return uploading
    ? "uploadDescription"
    : job?.state === "running"
      ? inspecting
        ? "analyzingDescription"
        : (stages[job.stage] ?? "processFallback")
      : job?.state === "success"
        ? inspecting
          ? "analysisDescription"
          : "readyDescription"
        : job?.state === "failed"
          ? "failedDescription"
          : job?.state === "cancelling"
            ? "cancelling"
            : "anotherBook";
}
