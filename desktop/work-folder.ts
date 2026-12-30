import fs from "node:fs/promises";
import path from "node:path";

/** The working folder chosen earlier; undefined for the usual one. */
export async function readWorkFolder(file: string): Promise<string | undefined> {
  try {
    const { directory } = Object(JSON.parse(await fs.readFile(file, "utf8")));
    return typeof directory === "string" && path.isAbsolute(directory) ? directory : undefined;
  } catch {
    return undefined;
  }
}

export async function saveWorkFolder(file: string, directory: string | undefined): Promise<void> {
  if (directory) await fs.writeFile(file, JSON.stringify({ directory }));
  else await fs.rm(file, { force: true });
}
