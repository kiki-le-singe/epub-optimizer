import { useEffect, useRef, useState, type ReactNode } from "react";
import { uiMessages } from "../src/ui/translations.js";
import { Alert, AlertDescription } from "./components/ui/alert.js";
import { Card, CardContent } from "./components/ui/card.js";
import { AppHeader } from "./components/app/AppHeader.js";
import { BookPanel } from "./components/app/BookPanel.js";
import { OptionsPanel } from "./components/app/OptionsPanel.js";
import { Footer, Hero } from "./components/app/PageText.js";
import { ResultCard } from "./components/app/ResultCard.js";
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
  const [file, setFile] = useState<File | null>(null);
  const [preset, setPreset] = useState<Preset>("balanced");
  const [webp, setWebp] = useState(false);
  const [cover, setCover] = useState(false);
  const [png, setPng] = useState(false);
  const [job, setJob] = useState<Job | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadPercent, setUploadPercent] = useState(0);
  const [cancelling, setCancelling] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState<FormError>(null);
  const epoch = useRef(0);
  const submitting = useRef(false);
  const busy = uploading || isActive(job);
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

  // One poller owns the current job. Epochs prevent late reads replacing a new upload.
  useEffect(() => {
    if (uploading) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const controller = new AbortController();
    const version = epoch.current;
    const refresh = async () => {
      try {
        const value = await request<Job | null>(token, "/api/job", { signal: controller.signal });
        if (disposed || version !== epoch.current) return;
        setJob(value);
        if (isActive(value)) {
          setPreset(value!.preset);
          // Analyses and EPUBCheck checks carry no image options: keep the user's choices.
          if ((value!.mode ?? "optimize") === "optimize") {
            setWebp(value!.webp === true);
            setCover(value!.cover === true);
            setPng(value!.png === true);
          }
          timer = setTimeout(() => {
            void refresh();
          }, 700);
        }
      } catch (value) {
        if (!disposed && version === epoch.current) showError(value);
      }
    };
    void refresh();
    return () => {
      disposed = true;
      controller.abort();
      clearTimeout(timer);
    };
  }, [token, uploading]);

  const selectFile = (files: FileList | File[]) => {
    if (busy || submitting.current) return;
    if (files.length !== 1) {
      setError({ code: "selectOne" });
      return;
    }
    const candidate = files[0]!;
    if (!/\.epub$/i.test(candidate.name) || !candidate.size || candidate.size > maxUpload) {
      setError({ code: "invalidFile", values: { limit: Math.floor(maxUpload / 1048576) } });
      return;
    }
    setFile(candidate);
    setError(null);
  };
  const start = async (mode: Mode = "optimize") => {
    if (!file || busy || submitting.current) return;
    submitting.current = true;
    epoch.current++;
    setError(null);
    setJob(null);
    setUploading(true);
    setUploadPercent(0);
    try {
      setJob(
        await upload(token, file, preset, setUploadPercent, mode, {
          webp: webp && preset !== "lossless",
          cover,
          png: png && preset === "lossless",
        })
      );
    } catch (value) {
      showError(value);
    } finally {
      submitting.current = false;
      setUploading(false);
    }
  };
  const cancel = async () => {
    if (!job || cancelling) return;
    setCancelling(true);
    try {
      setJob(await request<Job>(token, "/api/jobs/" + job.id + "/cancel", { method: "POST" }));
    } catch (value) {
      showError(value);
    } finally {
      setCancelling(false);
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
                file={file}
                busy={busy}
                dragging={dragging}
                setDragging={setDragging}
                selectFile={selectFile}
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
                busy={busy}
                hasFile={!!file}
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
        {(uploading || job) && (
          <ResultCard
            job={job}
            file={file}
            uploading={uploading}
            uploadPercent={uploadPercent}
            busy={busy}
            cancelling={cancelling}
            cancel={() => {
              void cancel();
            }}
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
