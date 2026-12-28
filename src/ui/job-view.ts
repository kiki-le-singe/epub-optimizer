import type { Preset } from "../types.js";
import type { UiImageComparison } from "./images.js";
import type { UiOptions } from "./options.js";
import type { UiKey } from "./translations.js";
import type { UiDiagnosis, UiMode, UiSummary, UiValidation } from "./worker.js";

/** What the page knows about a book: no path, and no text from the book but a few file names. */
export interface JobView extends Partial<UiOptions> {
  id: string;
  name: string;
  preset: Preset;
  mode?: UiMode;
  /** A WebP version of a book above its maximum size: offered, being built, or not kept. */
  webpRetry?: "available" | "running" | "heavier" | "failed";
  state: "uploading" | "running" | "cancelling" | "success" | "failed" | "cancelled";
  stage: string;
  summary?: UiSummary;
  diagnosis?: UiDiagnosis;
  validation?: UiValidation;
  comparisons?: UiImageComparison[];
  error?: string;
  errorCode?: UiKey;
  reports?: { json: boolean; html: boolean };
}
