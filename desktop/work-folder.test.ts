import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { readWorkFolder, saveWorkFolder } from "./work-folder.js";

it("remembers the working folder until the usual one comes back", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "epub-desktop-work-"));
  onTestFinished(() => fs.rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, "work-folder.json");
  expect(await readWorkFolder(file)).toBeUndefined();
  await saveWorkFolder(file, "/Volumes/Été 1");
  expect(await readWorkFolder(file)).toBe("/Volumes/Été 1");
  await saveWorkFolder(file, undefined);
  await saveWorkFolder(file, undefined);
  expect(await readWorkFolder(file)).toBeUndefined();
  for (const text of ["", "null", "[]", '{"directory":"relative"}', '{"directory":1}']) {
    await fs.writeFile(file, text);
    expect(await readWorkFolder(file)).toBeUndefined();
  }
});
