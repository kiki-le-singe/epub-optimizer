// The "epub-optimizer" command of the terminal: a link to this application, added on request.
import type { MessageBoxOptions } from "electron";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { fill, type DesktopTexts } from "./texts.js";

/** macOS searches this folder by default, but only an administrator can write there. */
export const commandLink = { path: "/usr/local/bin/epub-optimizer" };

/** End of every link made by this application, wherever it was installed. */
const LAUNCHER = ".app/Contents/Resources/bin/epub-optimizer";

const AS_ADMINISTRATOR = `on run {command, reason}
  do shell script command with prompt reason with administrator privileges
end run`;

type Run = (command: string, args: string[]) => Promise<unknown>;

export interface CommandHost {
  /** The command inside this application. */
  launcher: string;
  /** False while the application can still move, for example before it is installed. */
  installed: boolean;
  texts: DesktopTexts;
  ask: (options: MessageBoxOptions) => Promise<{ response: number }>;
  run?: Run;
}

/** "other" is a command that this application did not add: it is never changed. */
async function readState(launcher: string): Promise<"absent" | "ready" | "other"> {
  try {
    const target = await fs.readlink(commandLink.path);
    if (target === launcher) return "ready";
    return target.endsWith(LAUNCHER) ? "absent" : "other";
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "ENOENT") return "absent";
    if (code === "EINVAL") return "other";
    throw error;
  }
}

const quote = (text: string): string => `'${text.replaceAll("'", `'\\''`)}'`;

/** Removes our link, then adds the given one. False when the user gives no password. */
async function changeLink(launcher: string | undefined, reason: string, run: Run) {
  const link = quote(commandLink.path);
  const folder = path.dirname(commandLink.path);
  // The password can be typed much later: what is there is checked again.
  let script = `case "$(readlink ${link})" in *${LAUNCHER}) rm ${link};; esac`;
  if (launcher) script += `; mkdir -p -m 755 ${quote(folder)} && ln -s ${quote(launcher)} ${link}`;
  const writable = await fs.access(folder, fs.constants.W_OK).then(
    () => true,
    () => false
  );
  try {
    if (writable) await run("/bin/sh", ["-c", script]);
    else await run("/usr/bin/osascript", ["-e", AS_ADMINISTRATOR, script, reason]);
    return true;
  } catch (error) {
    // The number of a refusal is the same in every language.
    if (!writable && String((error as { stderr?: string }).stderr).includes("(-128)")) return false;
    throw error;
  }
}

/** Shows whether the command is there, and offers to add or remove it. */
export async function manageCommand(host: CommandHost): Promise<void> {
  const { launcher, texts, ask, run = promisify(execFile) } = host;
  const tell = (message: string, detail?: string) => ask({ type: "info", message, detail });
  const showReady = async (): Promise<void> => {
    const { response } = await ask({
      type: "info",
      message: texts.commandReady,
      detail: texts.commandReadyDetail,
      buttons: [texts.ok, texts.commandRemove],
      defaultId: 0,
      cancelId: 0,
    });
    if (response !== 1 || !(await changeLink(undefined, texts.commandReason, run))) return;
    await tell(texts.commandRemoved);
  };
  try {
    const state = await readState(launcher);
    if (state === "ready") return await showReady();
    if (state === "other") {
      const values = { place: commandLink.path };
      await tell(texts.commandOther, fill(texts.commandOtherDetail, values));
      return;
    }
    if (!host.installed) {
      await tell(texts.commandMove, texts.commandMoveDetail);
      return;
    }
    const { response } = await ask({
      type: "question",
      message: texts.commandAdd,
      detail: fill(texts.commandAddDetail, { folder: path.dirname(commandLink.path) }),
      buttons: [texts.add, texts.cancel],
      defaultId: 0,
      cancelId: 1,
    });
    if (response !== 0 || !(await changeLink(launcher, texts.commandReason, run))) return;
    if ((await readState(launcher)) !== "ready") throw new Error(commandLink.path);
    await showReady();
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    await ask({ type: "warning", message: texts.commandFailed, detail });
  }
}
