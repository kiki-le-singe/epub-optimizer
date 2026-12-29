import { execFile, spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { commandLink, manageCommand } from "./command.js";
import { textsFor } from "./texts.js";

const texts = textsFor("en");
const usual = commandLink.path;
let root: string;
let launcher: string;
beforeEach(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "epub-command-")));
  // Quotes and spaces must reach the shell unchanged.
  launcher = path.join(root, "It's here/EPUB Optimizer.app/Contents/Resources/bin/epub-optimizer");
  await fs.mkdir(path.dirname(launcher), { recursive: true });
  commandLink.path = path.join(root, "the bin", "epub-optimizer");
});
afterEach(async () => {
  commandLink.path = usual;
  await fs.rm(root, { recursive: true, force: true });
});

/** Opens the menu entry and gives these answers; returns the questions. */
async function open(answers: number[], options: { installed?: boolean; run?: typeof admin } = {}) {
  const asked: string[] = [];
  const ask = vi.fn(async ({ message, type }: { message: string; type?: string }) => {
    asked.push(type === "warning" ? `! ${message}` : message);
    return { response: answers.shift() ?? 0 };
  });
  await manageCommand({ launcher, installed: true, texts, ask, ...options });
  expect(answers).toEqual([]);
  return asked;
}

/** The administrator, who only runs the script that was shown to macOS. */
const admin = vi.fn(async (command: string, args: string[]): Promise<unknown> => {
  expect(command).toBe("/usr/bin/osascript");
  expect(args[3]).toBe(texts.commandReason);
  return promisify(execFile)("/bin/sh", ["-c", args[2]!]);
});

it("adds the command after a question, then removes it", async () => {
  await fs.mkdir(path.dirname(commandLink.path));
  expect(await open([1])).toEqual([texts.commandAdd]);
  await expect(fs.lstat(commandLink.path)).rejects.toThrow("ENOENT");
  expect(await open([0, 0])).toEqual([texts.commandAdd, texts.commandReady]);
  expect(await fs.readlink(commandLink.path)).toBe(launcher);
  // Leaving the window open or closing it keeps the command.
  expect(await open([0])).toEqual([texts.commandReady]);
  expect(await fs.readlink(commandLink.path)).toBe(launcher);
  expect(await open([1, 0])).toEqual([texts.commandReady, texts.commandRemoved]);
  expect(await fs.readdir(path.dirname(commandLink.path))).toEqual([]);
});

it("asks macOS for an administrator when the folder is protected or missing", async () => {
  expect(await open([0, 0], { run: admin })).toEqual([texts.commandAdd, texts.commandReady]);
  expect(admin).toHaveBeenCalledOnce();
  expect(await fs.readlink(commandLink.path)).toBe(launcher);
});

it("stops quietly without a password, and explains any other failure", async () => {
  const fail = (stderr: string) => async () => {
    throw Object.assign(new Error("Command failed"), { stderr });
  };
  const refused = fail("execution error: L’utilisateur a annulé. (-128)");
  expect(await open([0], { run: refused })).toEqual([texts.commandAdd]);
  const broken = fail("ln: Read-only file system");
  expect(await open([0, 0], { run: broken })).toEqual([
    texts.commandAdd,
    `! ${texts.commandFailed}`,
  ]);
  // A script that ends well without making the link is a failure too.
  expect(await open([0, 0], { run: async () => undefined })).toEqual([
    texts.commandAdd,
    `! ${texts.commandFailed}`,
  ]);
});

it("replaces the link of an application that was moved", async () => {
  await fs.mkdir(path.dirname(commandLink.path));
  const old = "/Old place/EPUB Optimizer.app/Contents/Resources/bin/epub-optimizer";
  await fs.symlink(old, commandLink.path);
  await open([0, 0]);
  expect(await fs.readlink(commandLink.path)).toBe(launcher);
});

it("never changes the command of another program", async () => {
  await fs.mkdir(path.dirname(commandLink.path));
  const npm = "../lib/node_modules/epub-optimizer/dist/src/pipeline.js";
  await fs.symlink(npm, commandLink.path);
  expect(await open([0])).toEqual([texts.commandOther]);
  expect(await fs.readlink(commandLink.path)).toBe(npm);
  await fs.rm(commandLink.path);
  await fs.writeFile(commandLink.path, "a program");
  expect(await open([0])).toEqual([texts.commandOther]);
  expect(await fs.readFile(commandLink.path, "utf8")).toBe("a program");
});

it("keeps a command that appears while the password is typed", async () => {
  const late = vi.fn(async (command: string, args: string[]) => {
    await fs.mkdir(path.dirname(commandLink.path));
    await fs.writeFile(commandLink.path, "a program");
    return admin(command, args);
  });
  expect(await open([0, 0], { run: late })).toEqual([texts.commandAdd, `! ${texts.commandFailed}`]);
  expect(await fs.readFile(commandLink.path, "utf8")).toBe("a program");
});

it("waits for the application to be in its final place", async () => {
  expect(await open([0], { installed: false })).toEqual([texts.commandMove]);
});

it("starts the application as a command, through a link, with its own tools", async () => {
  const contents = path.join(root, "It's here/EPUB Optimizer.app/Contents");
  await fs.copyFile(fileURLToPath(new URL("epub-optimizer.sh", import.meta.url)), launcher);
  await fs.chmod(launcher, 0o755);
  await fs.mkdir(path.join(contents, "MacOS"));
  await fs.writeFile(
    path.join(contents, "MacOS/EPUB Optimizer"),
    `#!/bin/sh
printf '%s\\n' "$ELECTRON_RUN_AS_NODE" "$JAVA_HOME" "\${PATH%%:*}" "$EPUBCHECK_PATH" "$PWD" "$@"
exit 3
`,
    { mode: 0o755 }
  );
  await fs.mkdir(path.dirname(commandLink.path));
  await fs.symlink(launcher, commandLink.path);
  const start = (args: string[], env = {}) => {
    const { status, stdout } = spawnSync(commandLink.path, args, {
      cwd: root,
      encoding: "utf8",
      env: { PATH: process.env.PATH, JAVA_HOME: "/old java", ...env },
    });
    return { status, lines: stdout.trimEnd().split("\n") };
  };
  const java = path.join(contents, "Resources/java");
  const pipeline = path.join(contents, "Resources/app/dist/src/pipeline.js");
  expect(start(["My book.epub", "--jpg-quality", "60"])).toEqual({
    status: 3,
    lines: [
      ...["1", java, path.join(java, "bin")],
      ...[path.join(contents, "Resources/epubcheck/epubcheck.jar"), root],
      ...[pipeline, "My book.epub", "--jpg-quality", "60"],
    ],
  });
  // Another EPUBCheck can still be chosen, as with the npm version.
  expect(start([], { EPUBCHECK_PATH: "/mine.jar" }).lines[3]).toBe("/mine.jar");
  const install = start(["--install-epubcheck"]);
  expect(install.status).toBe(0);
  expect(install.lines).toEqual([expect.stringContaining("nothing to install")]);
});
