import { useEffect, useRef, useState } from "react";
import type { WorkFolderView } from "../../src/ui/work-folder.js";
import { request } from "./api.js";

export interface WorkFolderControls extends WorkFolderView {
  /** Only the desktop application can use another folder. */
  available: boolean;
  /** A dialog of the system is open. */
  busy: boolean;
  choose: () => Promise<void>;
  /** Goes back to the usual folder. */
  reset: () => Promise<void>;
  reveal: () => Promise<void>;
}

/** Where the books are processed. The server owns this choice: the page only shows it. */
export function useWorkFolder(
  token: string,
  available: boolean,
  onError: (error: unknown) => void
): WorkFolderControls {
  const [view, setView] = useState<WorkFolderView>({});
  const [busy, setBusy] = useState(false);
  const failed = useRef(onError);
  failed.current = onError;

  const send = (action: string, init?: RequestInit): Promise<void> =>
    request<WorkFolderView>(token, "/api/work-folder" + action, init).then(
      setView,
      (error: unknown) => failed.current(error)
    );
  const post = async (action: string): Promise<void> => {
    setBusy(true);
    await send(action, { method: "POST" });
    setBusy(false);
  };
  useEffect(() => {
    if (available) void send("");
  }, [token, available]);

  return {
    ...view,
    available,
    busy,
    choose: () => post("/choose"),
    reset: () => post("/reset"),
    reveal: () => post("/reveal"),
  };
}
