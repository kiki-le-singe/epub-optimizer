import { useEffect, useRef, useState } from "react";
import type { FolderView } from "../../src/ui/folder.js";
import { optionsQuery, type UiOptions } from "../../src/ui/options.js";
import { request, type Preset } from "./api.js";

export type { FolderView };
const isWorking = (folder: FolderView | null): boolean =>
  !!folder && ["running", "cancelling"].includes(folder.state);

export interface FolderControls {
  /** Only the desktop application can read a folder. */
  available: boolean;
  folder: FolderView | null;
  /** A dialog of the system is open, or the folder is being processed. */
  busy: boolean;
  /** Resolves with the folder now chosen, which a cancelled dialog leaves as it was. */
  choose: (kind: "input" | "output") => Promise<FolderView | null>;
  forget: () => Promise<void>;
  start: (
    preset: Preset,
    options: UiOptions,
    choices: { jobs: number; replace: boolean }
  ) => Promise<void>;
  cancel: () => Promise<void>;
  reveal: () => Promise<void>;
}

/** The folder chosen in the desktop application. The server owns it: the page only follows. */
export function useFolder(
  token: string,
  available: boolean,
  onError: (error: unknown) => void
): FolderControls {
  const [folder, setFolder] = useState<FolderView | null>(null);
  const [asking, setAsking] = useState(false);
  const failed = useRef(onError);
  failed.current = onError;
  const working = isWorking(folder);

  const read = () => request<FolderView | null>(token, "/api/folder");
  const post = async (action: string): Promise<FolderView | null> => {
    const next = await request<FolderView | null>(token, "/api/folder/" + action, {
      method: "POST",
    }).catch((error: unknown) => {
      failed.current(error);
      // A refusal can come from a change in the folder: show what it holds now.
      return read().catch(() => folder);
    });
    setFolder(next);
    return next;
  };

  // A reloaded page finds the folder again.
  useEffect(() => {
    if (available) read().then(setFolder, (error: unknown) => failed.current(error));
  }, [token, available]);
  useEffect(() => {
    if (!working) return;
    let active = true;
    const timer = setInterval(() => {
      read().then(
        (value) => active && setFolder(value),
        (error: unknown) => active && failed.current(error)
      );
    }, 700);
    // The application asks before closing in the middle of a folder.
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => {
      active = false;
      clearInterval(timer);
      window.removeEventListener("beforeunload", warn);
    };
  }, [working, token]);

  return {
    available,
    folder,
    busy: asking || working,
    choose: async (kind) => {
      setAsking(true);
      const chosen = await post(kind);
      setAsking(false);
      return chosen;
    },
    forget: async () => void (await post("forget")),
    start: async (preset, options, { jobs, replace }) =>
      void (await post(
        `start?preset=${preset}&jobs=${jobs}` +
          (replace ? "&replace=1" : "") +
          optionsQuery(options)
      )),
    cancel: async () => void (await post("cancel")),
    reveal: async () => void (await post("reveal")),
  };
}
