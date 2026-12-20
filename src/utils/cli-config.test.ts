import { afterEach, beforeEach, expect, it, vi } from "vitest";
import fs from "fs-extra";
import os from "node:os";
import path from "node:path";
import { readCliConfig, protectCliConfig } from "./cli-config.js";
import { parseArguments } from "../cli.js";
let root: string;
const argv = process.argv;
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "epub-config-test-"));
});
afterEach(async () => {
  vi.restoreAllMocks();
  process.argv = argv;
  await fs.remove(root);
});
it("honors overwrite false unless the CLI explicitly enables replacement", async () => {
  const file = path.join(root, "config.json");
  await fs.writeJson(file, { overwrite: false });
  process.argv = ["node", "tool", "--config", file, "book.epub"];
  expect((await parseArguments()).overwrite).toBe(false);
  process.argv.push("--overwrite");
  expect((await parseArguments()).overwrite).toBe(true);
});
it("applies defaults < config < CLI including negated booleans and anchors config paths", async () => {
  const file = path.join(root, "options.json");
  await fs.writeJson(file, {
    preset: "lossless",
    fonts: true,
    input: "book.epub",
    "jpg-quality": 85,
  });
  process.argv = ["node", "tool", "--config", file, "--no-fonts", "--jpg-quality", "90"];
  const args = await parseArguments();
  expect(args.preset).toBe("lossless");
  expect(args.fonts).toBe(false);
  expect(args.input).toBe(path.join(root, "book.epub"));
  expect(args.jpgQuality).toBe(90);
  expect(args.convertPng).toBe(false);
});
it.each([
  { "apply-storage-plan": "plan.json" },
  { __proto__: null, include: "other.json" },
  { fonts: "yes" },
  { "jpg-quality": null },
  [],
])("rejects unsafe or mistyped config %j", async (value) => {
  const file = path.join(root, "config.json");
  await fs.writeJson(file, value);
  expect(() => readCliConfig(file)).toThrow();
});
it("validates configured modes and numeric ranges through the CLI", async () => {
  vi.spyOn(process, "exit").mockImplementation(() => {
    throw new Error("CLI rejected configuration");
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
  const file = path.join(root, "config.json");
  await fs.writeJson(file, { batch: "books", input: "book.epub", "output-dir": "out" });
  process.argv = ["node", "tool", "--config", file];
  await expect(parseArguments()).rejects.toThrow("CLI rejected configuration");
  await fs.writeJson(file, { "image-concurrency": 0 });
  await expect(parseArguments()).rejects.toThrow("CLI rejected configuration");
});
it("rejects oversized files, symlinks and prototype keys", async () => {
  const file = path.join(root, "config.json");
  await fs.writeFile(file, '{"__proto__":{}}');
  expect(() => readCliConfig(file)).toThrow("Unsupported");
  await fs.writeFile(file, " ".repeat(65537));
  expect(() => readCliConfig(file)).toThrow("64 KiB");
  const link = path.join(root, "link.json");
  await fs.symlink(file, link);
  expect(() => readCliConfig(link)).toThrow();
});

it("preserves configuration from output/report aliases and watcher/batch generated resources", async () => {
  const file = path.join(root, "config.json");
  await fs.writeJson(file, { strict: true });
  const alias = path.join(root, "alias.json");
  await fs.link(file, alias);
  expect(() => protectCliConfig(file, [file])).toThrow("must be different");
  expect(() => protectCliConfig(file, [alias])).toThrow("must be different");
  expect(() => protectCliConfig(file, [], root)).toThrow("outside the batch/watch");
  expect(() =>
    protectCliConfig(file, [path.join(root, "output.epub")], path.join(root, "new-out"))
  ).not.toThrow();
  expect(await fs.readJson(file)).toEqual({ strict: true });
});

it("lets a book given directly replace the configured input but keeps the configured output", async () => {
  const file = path.join(root, "options.json");
  await fs.writeJson(file, { input: "configured.epub", output: "configured-out.epub" });
  process.argv = ["node", "tool", "direct.epub", "--config", file];
  expect(await parseArguments()).toMatchObject({
    input: "direct.epub",
    output: path.join(root, "configured-out.epub"),
  });
  process.argv = ["node", "tool", "--config", file];
  expect((await parseArguments()).defaultInput).toBe(false);
});

it("applies configured cleanup and keeps a configured temporary directory", async () => {
  const file = path.join(root, "options.json");
  process.argv = ["node", "tool", "book.epub", "--config", file];
  for (const [settings, clean] of [
    [{}, true],
    [{ clean: false }, false],
    [{ temp: "work" }, false],
    [{ temp: "work", clean: true }, true],
  ] as const) {
    await fs.writeJson(file, settings);
    expect((await parseArguments()).clean).toBe(clean);
  }
});
