import type { ImageSize, TargetSize } from "../../src/ui/limits.js";
import type { UiKey } from "../../src/ui/translations.js";
import type { UiImageComparison } from "../../src/ui/images.js";
import type { UiDiagnosis, UiMode, UiSummary, UiValidation } from "../../src/ui/worker.js";

export type { UiDiagnosis as Diagnosis, UiMode as Mode };

export type Preset = "balanced" | "lossless" | "author";
export interface Job {
  id: string;
  name: string;
  preset: Preset;
  mode?: UiMode;
  webp?: boolean;
  cover?: boolean;
  png?: boolean;
  imageSize?: ImageSize;
  targetSize?: TargetSize;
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
export interface ImageOptions {
  webp: boolean;
  cover: boolean;
  /** Recompress PNG images without changing pixels; lossless preset only. */
  png: boolean;
  /** Longest image side; undefined keeps the preset's limit. Not with the lossless preset. */
  imageSize?: ImageSize;
  /** Best-effort maximum size in megabytes. Not with the lossless preset. */
  targetSize?: TargetSize;
}
export class ApiError extends Error {
  readonly code?: UiKey;
  constructor(message: string, code?: UiKey) {
    super(message);
    this.code = code;
  }
}
export async function request<T>(
  token: string,
  url: string,
  options: RequestInit = {}
): Promise<T> {
  const response = await fetch(url, { ...options, headers: { "X-Epub-Token": token } });
  const data = await response.json();
  if (!response.ok) throw new ApiError(data.error || "Local request failed", data.code);
  return data as T;
}
export function upload(
  token: string,
  file: File,
  preset: Preset,
  progress: (value: number) => void,
  mode: UiMode = "optimize",
  images?: ImageOptions,
  /** Add the book to the current series instead of replacing its results. */
  keep = false
): Promise<Job> {
  const query =
    "preset=" +
    preset +
    (mode !== "optimize"
      ? "&mode=" + mode
      : (["webp", "cover", "png"] as const)
          .map((name) => (images?.[name] ? `&${name}=1` : ""))
          .join("") +
        (images?.imageSize === undefined ? "" : "&size=" + images.imageSize) +
        (images?.targetSize === undefined ? "" : "&target=" + images.targetSize)) +
    (keep ? "&keep=1" : "");
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/jobs?" + query);
    xhr.setRequestHeader("Content-Type", "application/epub+zip");
    xhr.setRequestHeader("X-Epub-Name", encodeURIComponent(file.name));
    xhr.setRequestHeader("X-Epub-Token", token);
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) progress(Math.round((event.loaded / event.total) * 100));
    };
    xhr.onload = () => {
      try {
        const data = JSON.parse(xhr.responseText);
        if (xhr.status < 200 || xhr.status >= 300) reject(new ApiError(data.error, data.code));
        else resolve(data as Job);
      } catch {
        reject(new ApiError("Invalid local response", "localError"));
      }
    };
    xhr.onerror = () => reject(new ApiError("Connection lost", "connectionLost"));
    xhr.onabort = () => reject(new ApiError("Connection lost", "connectionLost"));
    xhr.send(file);
  });
}
