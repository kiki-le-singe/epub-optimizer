import { askFolder, shownPath, type FolderHost } from "./host.js";
import { HttpError } from "./http.js";
import type { JobStore } from "./jobs.js";

/** What the page knows about the working folder. Paths are only shown, never read back. */
export interface WorkFolderView {
  /** Folder chosen by the user; the temporary folder of the system otherwise. */
  path?: string;
  /** The folder of the last visit could not be used, for example without its drive. */
  lost?: string;
}

/** Where the books are extracted and processed, for the desktop application. */
export class WorkFolder {
  private readonly host: FolderHost;
  private readonly store: JobStore;
  private readonly closed = new AbortController();
  private lost?: string;

  constructor(host: FolderHost, store: JobStore) {
    this.host = host;
    this.store = store;
  }

  view(): WorkFolderView {
    const directory = this.store.workFolder;
    return directory ? { path: shownPath(directory) } : this.lost ? { lost: this.lost } : {};
  }

  /** Uses the folder of the last visit again. Its drive may be missing today, and back tomorrow. */
  async restore(): Promise<void> {
    const saved = this.host.workFolder;
    if (!saved) return;
    await this.store.setWorkFolder(saved).catch(() => {
      this.lost = shownPath(saved);
    });
  }

  async choose(): Promise<void> {
    await this.alone(async () => {
      const chosen = await askFolder(
        this.host,
        this.closed.signal,
        "work",
        this.store.workFolder ?? undefined
      );
      if (chosen) await this.use(chosen);
    });
  }

  /** Goes back to the temporary folder of the system. */
  async reset(): Promise<void> {
    await this.alone(() => this.use(undefined));
  }

  async reveal(): Promise<void> {
    const directory = this.store.workFolder;
    if (!directory) throw new HttpError(404, "notFound");
    await this.host.reveal(directory).catch(() => {
      throw new HttpError(409, "workFolderLost");
    });
  }

  close(): void {
    this.closed.abort();
  }

  private async use(directory: string | undefined): Promise<void> {
    await this.store.setWorkFolder(directory);
    this.lost = undefined;
    await this.host.saveWorkFolder?.(this.store.workFolder);
  }

  /** Nothing else starts while the folder changes. */
  private async alone(action: () => Promise<void>): Promise<void> {
    this.store.reserve();
    try {
      await action();
    } finally {
      this.store.release();
    }
  }
}
