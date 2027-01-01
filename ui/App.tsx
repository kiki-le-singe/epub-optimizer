import { useEffect, useRef, useState, type ReactNode } from "react";
import { imagesPerBook, MAX_BOOKS } from "../src/ui/limits.js";
import { allowedOptions, DEFAULT_PRESET, NO_OPTIONS, pickOptions } from "../src/ui/options.js";
import { uiMessages } from "../src/ui/translations.js";
import { Alert, AlertDescription } from "./components/ui/alert.js";
import { Card, CardContent } from "./components/ui/card.js";
import { AppHeader } from "./components/app/AppHeader.js";
import { BookPanel } from "./components/app/BookPanel.js";
import { OptionsPanel } from "./components/app/OptionsPanel.js";
import { FolderCard } from "./components/app/FolderCard.js";
import { FOLDER_CHOICES, FolderSettings } from "./components/app/FolderSettings.js";
import { Footer, Hero } from "./components/app/PageText.js";
import { ResultCard } from "./components/app/ResultCard.js";
import { SeriesCard } from "./components/app/SeriesCard.js";
import { SettingsFile } from "./components/app/SettingsFile.js";
import { StorageCard } from "./components/app/StorageCard.js";
import { WatchCard } from "./components/app/WatchCard.js";
import { WorkFolderOptions } from "./components/app/WorkFolderOptions.js";
import {
  applyTheme,
  initialLanguage,
  initialSettings,
  initialTheme,
  preferences,
  saveSettings,
} from "./lib/preferences.js";
import { ApiError, request, upload, type Job, type Mode } from "./lib/api.js";
import { useFolder } from "./lib/folder.js";
import { createTranslator, formatSize } from "./lib/i18n.js";
import { isActive } from "./lib/job.js";
import { useWorkFolder } from "./lib/work-folder.js";
import type { UiKey } from "../src/ui/translations.js";

type FormError = {
  code?: UiKey;
  message?: string;
  values?: Record<string, string | number>;
  /** About the chosen files or folder: shown beside them. */
  selection?: boolean;
} | null;

/** Brings a part of the page into view, without movement for those who asked for none. */
function reveal(element: HTMLElement | null, block: ScrollLogicalPosition): void {
  const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  element?.scrollIntoView({ block, behavior: still ? "auto" : "smooth" });
}

export function App({
  token,
  maxUpload,
  imageConcurrency = 1,
  folders: foldersAvailable = false,
}: {
  token: string;
  maxUpload: number;
  /** Images of a book processed at the same time, unless the user chooses. */
  imageConcurrency?: number;
  /** The desktop application can process a folder of this computer. */
  folders?: boolean;
}): ReactNode {
  const [language, setLanguage] = useState(initialLanguage);
  const [theme, setTheme] = useState(initialTheme);
  const [files, setFiles] = useState<File[]>([]);
  const [saved] = useState(initialSettings);
  const [preset, setPreset] = useState(saved.preset);
  const [chosenOptions, setOptions] = useState(saved.options);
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
  const results = useRef<HTMLDivElement>(null);
  const problem = useRef<HTMLDivElement>(null);
  const [starts, setStarts] = useState(0);
  // Usually the last book, but any of them can be tried again with WebP.
  const active = jobs.find(isActive) ?? null;
  const latest = active ?? jobs.at(-1) ?? null;
  const series = jobs.length + waiting.length > 1;
  // Follow the current book until the user picks another one of the series.
  const picked = jobs.find((job) => job.id === pinned);
  const shown = picked ?? (uploading ? null : latest);
  const showsUpload = uploading && !picked;
  const t = createTranslator(language);
  const size = (bytes: number) => formatSize(bytes, language);
  const showError = (value: unknown, selection = false) =>
    setError({
      ...(value instanceof ApiError
        ? { code: value.code, message: value.message }
        : { code: "connectionLost" }),
      selection,
    });
  const folders = useFolder(token, foldersAvailable, (value, working) =>
    showError(value, !working)
  );
  const { folder } = folders;
  const workFolder = useWorkFolder(token, foldersAvailable, showError);
  // Files are only kept in a folder that the user chose, which can be missing today.
  const options = workFolder.path ? chosenOptions : { ...chosenOptions, keepFiles: false };
  const [folderChoices, setFolderChoices] = useState(FOLDER_CHOICES);
  const busy = running || retrying || active !== null || folders.busy || workFolder.busy;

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

  useEffect(() => saveSettings(preset, chosenOptions), [preset, chosenOptions]);

  // The start button is always visible, the results are below the settings.
  useEffect(() => {
    if (starts) reveal(results.current, "start");
  }, [starts]);
  // Finished results can be taller than the window: show the download, which is at their end.
  // Someone who scrolled away is left alone.
  useEffect(() => {
    const element = results.current;
    if (!starts || busy || !element) return;
    if (element.getBoundingClientRect().top >= window.innerHeight) return;
    const end = folder ? "#folder" : "#download-all, #download";
    reveal(element.querySelector<HTMLElement>(end) ?? element, "nearest");
  }, [busy]);
  useEffect(() => {
    if (error) reveal(problem.current, "nearest");
    // A lost connection is reported again and again: the page moves once.
  }, [error?.code, error?.message]);

  // A reloaded page finds a watched folder again.
  const watched = !!(folder?.watch ?? folder?.storage);
  useEffect(() => {
    if (watched) setFolderChoices((choices) => ({ ...choices, task: "watch" }));
  }, [watched]);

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
      if (!retried && (job.mode ?? "optimize") === "optimize") setOptions(pickOptions(job));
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
    const limit = size(maxUpload);
    const valid = [...chosen].filter(
      (file) => /\.epub$/i.test(file.name) && file.size > 0 && file.size <= maxUpload
    );
    if (!valid.length) {
      setError({ code: "invalidFile", values: { limit }, selection: true });
      return;
    }
    if (valid.length > MAX_BOOKS) {
      setError({ code: "tooManyBooks", values: { count: MAX_BOOKS }, selection: true });
      return;
    }
    const ignored = chosen.length - valid.length;
    if (folder) void folders.forget();
    setFiles(valid);
    setError(
      ignored ? { code: "filesIgnored", values: { count: ignored, limit }, selection: true } : null
    );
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
  const chooseFolder = async () => {
    setError(null);
    const chosen = await folders.choose("input");
    if (!chosen) return;
    setFiles([]);
    // Nothing to process now: the user probably wants to add the books later.
    const usual = chosen.books.length ? "once" : "watch";
    const task = chosen.input === folder?.input ? folderChoices.task : usual;
    setFolderChoices((choices) => ({ ...choices, task, replace: false }));
  };
  const startFolder = async () => {
    if (busy || submitting.current) return;
    submitting.current = true;
    setError(null);
    const allowed = allowedOptions(options, preset);
    const started =
      folderChoices.task === "watch"
        ? await folders.watch(preset, allowed, folderChoices.settle)
        : await folders.start(preset, allowed, folderChoices);
    if (started) setStarts((count) => count + 1);
    // The next run asks again before it replaces these results.
    setFolderChoices((choices) => ({ ...choices, replace: false }));
    submitting.current = false;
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
    setStarts((count) => count + 1);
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
          allowedOptions(options, preset),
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

  const alert = error && (
    <Alert ref={problem} variant="destructive" className="mt-5">
      <AlertDescription>
        {error.code ? t(error.code, error.values) : error.message}
      </AlertDescription>
    </Alert>
  );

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
        className="mx-auto max-w-[1192px] px-5 pt-6 pb-8 sm:px-8"
        onDragOver={(event) => event.preventDefault()}
        onDrop={(event) => event.preventDefault()}
      >
        <Hero t={t} />
        <form
          id="optimizer"
          onSubmit={(event) => {
            event.preventDefault();
            void (folder ? startFolder() : start());
          }}
        >
          {/* "clip" keeps the round corners and, unlike "hidden", lets the start button stick. */}
          <Card className="overflow-clip rounded-[20px] shadow-sm">
            <CardContent className="grid p-0 md:grid-cols-[1.13fr_1fr]">
              <BookPanel
                files={files}
                busy={busy}
                dragging={dragging}
                setDragging={setDragging}
                selectFiles={selectFiles}
                maxUpload={maxUpload}
                folders={folders}
                chooseFolder={() => void chooseFolder()}
                size={size}
                t={t}
              >
                {error?.selection && alert}
                {folder && (
                  <FolderSettings
                    folder={folder}
                    controls={folders}
                    choices={folderChoices}
                    setChoices={setFolderChoices}
                    busy={busy}
                    t={t}
                  />
                )}
              </BookPanel>
              <OptionsPanel
                preset={preset}
                setPreset={setPreset}
                options={options}
                setOptions={setOptions}
                reset={() => {
                  setPreset(DEFAULT_PRESET);
                  setOptions(NO_OPTIONS);
                }}
                busy={busy}
                books={files.length}
                folder={folder && folderChoices.task}
                imageConcurrency={
                  folder && folderChoices.task === "once"
                    ? imagesPerBook(imageConcurrency, folderChoices.jobs)
                    : imageConcurrency
                }
                start={(mode) => {
                  void start(mode);
                }}
                language={language}
                advanced={
                  <>
                    {workFolder.available && (
                      <WorkFolderOptions
                        controls={workFolder}
                        keepFiles={options.keepFiles}
                        setKeepFiles={(keepFiles) => setOptions({ ...options, keepFiles })}
                        busy={busy}
                        t={t}
                      />
                    )}
                    <SettingsFile
                      preset={preset}
                      options={options}
                      load={(loaded, values) => {
                        setPreset(loaded);
                        setOptions(values);
                      }}
                      canKeepFiles={workFolder.path !== undefined}
                      busy={busy}
                      t={t}
                    />
                  </>
                }
                t={t}
              />
            </CardContent>
          </Card>
        </form>
        <div ref={results} className="scroll-mt-5">
          {!error?.selection && alert}
          {folder && folder.state !== "ready" && (
            <FolderCard folder={folder} controls={folders} language={language} size={size} t={t} />
          )}
          {folder?.watch && (
            <WatchCard
              watch={folder.watch}
              controls={folders}
              language={language}
              size={size}
              t={t}
            />
          )}
          {folder?.storage && (
            <StorageCard storage={folder.storage} controls={folders} size={size} t={t} />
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
        </div>
        <Footer folder={folder !== null} t={t} />
      </main>
    </>
  );
}
