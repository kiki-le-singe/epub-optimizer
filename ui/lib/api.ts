import type { Preset } from "../../src/types.js";
import { NO_OPTIONS, optionsQuery, timeLimit, type UiOptions } from "../../src/ui/options.js";
import type { UiKey } from "../../src/ui/translations.js";
import type { UiDiagnosis, UiMode } from "../../src/ui/worker.js";
import type { JobView } from "../../src/ui/job-view.js";

export type { JobView as Job, Preset, UiDiagnosis as Diagnosis, UiMode as Mode };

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
  options: UiOptions = NO_OPTIONS,
  /** Add the book to the current series instead of replacing its results. */
  keep = false
): Promise<JobView> {
  const query =
    "preset=" +
    preset +
    (mode !== "optimize" ? "&mode=" + mode : "") +
    optionsQuery(mode === "optimize" ? options : timeLimit(options)) +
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
        else resolve(data as JobView);
      } catch {
        reject(new ApiError("Invalid local response", "localError"));
      }
    };
    xhr.onerror = () => reject(new ApiError("Connection lost", "connectionLost"));
    xhr.onabort = () => reject(new ApiError("Connection lost", "connectionLost"));
    xhr.send(file);
  });
}
