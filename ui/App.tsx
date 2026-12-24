import { useEffect, useRef, useState, type ReactNode } from "react";
import { MAX_BOOKS, type ImageSize, type TargetSize } from "../src/ui/limits.js";
import { uiMessages } from "../src/ui/translations.js";
import { Alert, AlertDescription } from "./components/ui/alert.js";
import { Card, CardContent } from "./components/ui/card.js";
import { AppHeader } from "./components/app/AppHeader.js";
import { BookPanel } from "./components/app/BookPanel.js";
import { OptionsPanel } from "./components/app/OptionsPanel.js";
import { Footer, Hero } from "./components/app/PageText.js";
import { ResultCard } from "./components/app/ResultCard.js";
import { SeriesCard } from "./components/app/SeriesCard.js";
import { applyTheme, initialLanguage, initialTheme, preferences } from "./lib/preferences.js";
import { ApiError, request, upload, type Job, type Mode, type Preset } from "./lib/api.js";
import { createTranslator, formatSize } from "./lib/i18n.js";
import { isActive } from "./lib/job.js";
import type { UiKey } from "../src/ui/translations.js";

type FormError = {
  code?: UiKey;
  message?: string;
  values?: Record<string, string | number>;
} | null;

export function App({ token, maxUpload }: { token: string; maxUpload: number }): ReactNode {
  const [language, setLanguage] = useState(initialLanguage);
  const [theme, setTheme] = useState(initialTheme);
  const [files, setFiles] = useState<File[]>([]);
  const [preset, setPreset] = useState<Preset>("balanced");
  const [webp, setWebp] = useState(false);
  const [cover, setCover] = useState(false);
  const [png, setPng] = useState(false);
  const [imageSize, setImageSize] = useState<ImageSize>();
  const [targetSize, setTargetSize] = useState<TargetSize>();
  // The server keeps the jobs of the series; files not uploaded yet wait in this page.
  const [jobs, setJobs] = useState<Job[]>([]);
  const [waiting, setWaiting] = useState<File[]>([]);
  const [pinned, setPinned] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadPercent, setUploadPercent] = useState(0);
  const [stopping, setStopping] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState<FormError>(null);
  const epoch = useRef(0);
  const submitting = useRef(false);
  const stopped = useRef(false);
  // Usually the last book, but any of them can be tried again with WebP.
  const active = jobs.find(isActive) ?? null;
  const latest = active ?? jobs.at(-1) ?? null;
  const busy = running || retrying || active !== null;
  const series = jobs.length + waiting.length > 1;
  // Follow the current book until the user picks another one of the series.
  const picked = jobs.find((job) => job.id === pinned);
  const shown = picked ?? (uploading ? null : latest);
  const showsUpload = uploading && !picked;
  const t = createTranslator(language);
  const size = (bytes: number) => formatSize(bytes, language);
  const showError = (value: unknown) =>
    setError(
      value instanceof ApiError
        ? { code: value.code, message: value.message }
        : { code: "connectionLost" }
    );

  useEffect(() => {
    document.documentElement.lang = language;
    document.title = uiMessages[language].title;
    preferences.set("language", language);
  }, [language]);
  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const update = () => applyTheme(theme, media.matches);
    update();
    preferences.set("theme", theme);
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, [theme]);

  useEffect(() => {
    const prevent = (event: DragEvent) => event.preventDefault();
    window.addEventListener("dragover", prevent);
    window.addEventListener("drop", prevent);
    return () => {
      window.removeEventListener("dragover", prevent);
      window.removeEventListener("drop", prevent);
    };
  }, []);

  /** Rereads the series until no book is being processed. A newer epoch makes this reader stop. */
  const follow = async (version: number): Promise<void> => {
    for (;;) {
      const value = await request<Job[]>(token, "/api/jobs");
      if (version !== epoch.current) return;
      setJobs(value);
      const job = value.find(isActive);
      if (!job) return;
      // A WebP retry concerns one book: it must not change the options of the next ones.
      const retried = job.webpRetry === "running";
      if (!retried) setPreset(job.preset);
      // Analyses and EPUBCheck checks carry no image options: keep the user's choices.
      if (!retried && (job.mode ?? "optimize") === "optimize") {
        setWebp(job.webp === true);
        setCover(job.cover === true);
        setPng(job.png === true);
        setImageSize(job.imageSize);
        setTargetSize(job.targetSize);
      }
      await new Promise((resolve) => setTimeout(resolve, 700));
      if (version !== epoch.current) return;
    }
  };
  // A reloaded page finds the finished books and the one being processed.
  useEffect(() => {
    const version = ++epoch.current;
    follow(version).catch((value: unknown) => {
      if (version === epoch.current) showError(value);
    });
    return () => {
      epoch.current++;
    };
  }, [token]);

  // Waiting files exist only in this page: closing it would silently drop them.
  const unsent = running && waiting.length > 0;
  useEffect(() => {
    if (!unsent) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [unsent]);

  const selectFiles = (chosen: FileList | File[]) => {
    if (busy || submitting.current) return;
    const limit = Math.floor(maxUpload / 1048576);
    const valid = [...chosen].filter(
      (file) => /\.epub$/i.test(file.name) && file.size > 0 && file.size <= maxUpload
    );
    if (!valid.length) {
      setError({ code: "invalidFile", values: { limit } });
      return;
    }
    if (valid.length > MAX_BOOKS) {
      setError({ code: "tooManyBooks", values: { count: MAX_BOOKS } });
      return;
    }
    const ignored = chosen.length - valid.length;
    setFiles(valid);
    setError(ignored ? { code: "filesIgnored", values: { count: ignored, limit } } : null);
  };
  /** Asks the server to act on a job, then shows its new state. */
  const post = async (job: Job, action: "cancel" | "webp") => {
    const changed = await request<Job>(token, `/api/jobs/${job.id}/${action}`, { method: "POST" });
    setJobs((list) => list.map((item) => (item.id === changed.id ? changed : item)));
    return changed;
  };
  const cancel = (job: Job) => post(job, "cancel");
  /** Optimizes a finished book again with WebP images; the server keeps the lighter version. */
  const retryWebp = async (job: Job) => {
    if (busy || submitting.current) return;
    submitting.current = true;
    stopped.current = false;
    const version = ++epoch.current;
    setRetrying(true);
    setError(null);
    setPinned(job.id);
    try {
      const started = await post(job, "webp");
      // The user may have asked to stop before the server answered.
      if (stopped.current && started.state === "running") await cancel(started);
      await follow(version);
    } catch (value) {
      showError(value);
      await follow(version).catch(() => undefined);
    } finally {
      submitting.current = false;
      setRetrying(false);
      setStopping(false);
    }
  };
  const start = async (mode: Mode = "optimize") => {
    if (!files.length || busy || submitting.current) return;
    submitting.current = true;
    stopped.current = false;
    const version = ++epoch.current;
    setError(null);
    setJobs([]);
    setPinned(null);
    setWaiting(files);
    setRunning(true);
    let accepted = false;
    try {
      // One book at a time: a failed book does not stop the next ones, a refused upload does.
      for (const [index, file] of files.entries()) {
        if (stopped.current) break;
        setUploadPercent(0);
        setUploading(true);
        const job = await upload(
          token,
          file,
          preset,
          setUploadPercent,
          mode,
          {
            webp: webp && preset !== "lossless",
            cover,
            png: png && preset === "lossless",
            imageSize: preset === "lossless" ? undefined : imageSize,
            targetSize: preset === "lossless" ? undefined : targetSize,
          },
          index > 0
        );
        accepted = true;
        setUploading(false);
        setWaiting(files.slice(index + 1));
        setJobs((list) => [...list, job]);
        // The user may have stopped the series while this book was being copied.
        if (stopped.current && job.state === "running") await cancel(job);
        await follow(version);
      }
    } catch (value) {
      showError(value);
      // A refused first book leaves the earlier results on the server: show them again.
      if (!accepted) {
        setWaiting([]);
        await follow(version).catch(() => undefined);
      }
    } finally {
      submitting.current = false;
      setUploading(false);
      setRunning(false);
      setStopping(false);
    }
  };
  const stop = async () => {
    if (stopping) return;
    stopped.current = true;
    setStopping(true);
    try {
      if (latest?.state === "running") await cancel(latest);
    } catch (value) {
      showError(value);
    } finally {
      // A running series ends by itself once the current book has stopped.
      if (!submitting.current) setStopping(false);
    }
  };

  return (
    <>
      <AppHeader
        language={language}
        setLanguage={setLanguage}
        theme={theme}
        setTheme={setTheme}
        t={t}
      />
      <main
        className="mx-auto max-w-[1192px] px-5 pt-10 pb-8 sm:px-8 sm:pt-12"
        onDragOver={(event) => event.preventDefault()}
        onDrop={(event) => event.preventDefault()}
      >
        <Hero t={t} />
        <form
          id="optimizer"
          onSubmit={(event) => {
            event.preventDefault();
            void start();
          }}
        >
          <Card className="overflow-hidden rounded-[20px] shadow-sm">
            <CardContent className="grid p-0 md:grid-cols-[1.13fr_1fr]">
              <BookPanel
                files={files}
                busy={busy}
                dragging={dragging}
                setDragging={setDragging}
                selectFiles={selectFiles}
                maxUpload={maxUpload}
                size={size}
                t={t}
              />
              <OptionsPanel
                preset={preset}
                setPreset={setPreset}
                webp={webp}
                setWebp={setWebp}
                cover={cover}
                setCover={setCover}
                png={png}
                setPng={setPng}
                imageSize={imageSize}
                setImageSize={setImageSize}
                targetSize={targetSize}
                setTargetSize={setTargetSize}
                busy={busy}
                books={files.length}
                start={(mode) => {
                  void start(mode);
                }}
                t={t}
              />
            </CardContent>
          </Card>
        </form>
        {error && (
          <Alert variant="destructive" className="mt-5">
            <AlertDescription>
              {error.code ? t(error.code, error.values) : error.message}
            </AlertDescription>
          </Alert>
        )}
        {series && (
          <SeriesCard
            jobs={jobs}
            waiting={waiting}
            uploading={uploading}
            running={running}
            busy={busy}
            stopping={stopping}
            stop={() => {
              void stop();
            }}
            shown={shown?.id}
            show={setPinned}
            language={language}
            size={size}
            t={t}
          />
        )}
        {(showsUpload || shown) && (
          <ResultCard
            job={shown}
            fileName={waiting[0]?.name}
            uploading={showsUpload}
            uploadPercent={uploadPercent}
            busy={showsUpload || isActive(shown)}
            cancelling={stopping}
            retryWebp={(job) => {
              void retryWebp(job);
            }}
            locked={busy}
            cancel={
              series
                ? undefined
                : () => {
                    void stop();
                  }
            }
            language={language}
            size={size}
            t={t}
          />
        )}
        <Footer t={t} />
      </main>
    </>
  );
}
