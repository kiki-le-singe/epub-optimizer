import type { WebContents } from "electron";

/** Books opened from the Finder or dropped on the icon, waiting for the page to accept them. */
export class OpenedBooks {
  private waiting: string[] = [];
  private giving = false;

  /** macOS announces the files one by one, sometimes before the window exists. */
  add(file: string): void {
    if (/\.epub$/i.test(file) && !this.waiting.includes(file)) this.waiting.push(file);
  }

  /** Gives the books to the page as if the user had chosen them, once it accepts a choice. */
  async giveTo(contents: WebContents): Promise<void> {
    if (this.giving || !this.waiting.length) return;
    this.giving = true;
    try {
      while (this.waiting.length && !contents.isDestroyed()) {
        // Leaves time for the other files of the same drop, and for the current book to finish.
        await new Promise((resolve) => setTimeout(resolve, 200));
        if (contents.isDestroyed() || !(await acceptsBooks(contents))) continue;
        await chooseFiles(contents, this.waiting.splice(0));
      }
    } finally {
      this.giving = false;
    }
  }
}

const acceptsBooks = (contents: WebContents): Promise<boolean> =>
  contents.executeJavaScript(`document.querySelector("#file")?.disabled === false`).catch(
    // The window was closed or the page is still loading.
    () => false
  );

/**
 * Fills the file field of the page. The books are read from the disk when they are sent, and the
 * page applies its usual checks; it never learns where the files are.
 */
async function chooseFiles({ debugger: page }: WebContents, files: string[]): Promise<void> {
  const attached = page.isAttached();
  if (!attached) page.attach("1.3");
  try {
    const { root } = await page.sendCommand("DOM.getDocument");
    const { nodeId } = await page.sendCommand("DOM.querySelector", {
      nodeId: root.nodeId,
      selector: "#file",
    });
    await page.sendCommand("DOM.setFileInputFiles", { nodeId, files });
  } finally {
    if (!attached && page.isAttached()) page.detach();
  }
}
