import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { collectFiles } from "./files.js";

it("lists the files of a book, without those that macOS adds on external drives", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "epub-files-test-"));
  onTestFinished(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(path.join(root, "._folder"));
  const files: Array<[string, string]> = [
    ["a.xhtml", "<p/>"],
    ["._a.xhtml", "\0\x05\x16\x07metadata"],
    ["._folder/b.xhtml", "<p/>"],
    // The name alone proves nothing.
    ["._c.xhtml", "<p/>"],
    ["._empty.xhtml", ""],
  ];
  for (const [name, text] of files) await fs.writeFile(path.join(root, name), text);
  const found = await collectFiles(root, (file) => file.endsWith(".xhtml"));
  expect(found.map((file) => path.relative(root, file)).sort()).toEqual([
    ...["._c.xhtml", "._empty.xhtml", path.join("._folder", "b.xhtml"), "a.xhtml"],
  ]);
  expect(await collectFiles(path.join(root, "missing"), () => true)).toEqual([]);
});
