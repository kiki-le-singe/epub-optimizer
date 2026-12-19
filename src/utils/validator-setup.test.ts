import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BufferedResult } from "./buffered-process.js";

const runBufferedProcess = vi.hoisted(() => vi.fn());
vi.mock("./buffered-process.js", () => ({ runBufferedProcess }));

const success: BufferedResult = { status: 0, stdout: "", stderr: 'openjdk version "21"' };
const failure = (code: string): BufferedResult => ({
  status: null,
  stdout: "",
  stderr: "",
  error: Object.assign(new Error(code), { code }),
});

describe("validator setup", () => {
  let directory: string;
  let jar: string;

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), "validator-setup-"));
    jar = path.join(directory, "epubcheck.jar");
    fs.writeFileSync(jar, "jar");
    vi.resetModules();
    runBufferedProcess.mockReset().mockResolvedValue(success);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.doUnmock("./config.js");
    fs.rmSync(directory, { recursive: true, force: true });
  });

  async function load(epubcheckPath: string, explicit = true) {
    vi.stubEnv("EPUBCHECK_PATH", explicit ? epubcheckPath : undefined);
    vi.doMock("./config.js", () => ({ default: { epubcheckPath } }));
    return import("./validator-setup.js");
  }

  it("checks Java once when the validator is available", async () => {
    const { assertValidatorReady } = await load(jar);
    await assertValidatorReady();
    await assertValidatorReady();
    expect(runBufferedProcess).toHaveBeenCalledOnce();
    expect(runBufferedProcess).toHaveBeenCalledWith("java", ["-version"], expect.any(Number));
  });

  it("gives the install command when EPUBCheck is not installed", async () => {
    const { assertValidatorReady } = await load(path.join(directory, "absent.jar"), false);
    await expect(assertValidatorReady()).rejects.toThrow(
      'EPUBCheck is not installed. Install it with "npx epub-optimizer --install-epubcheck"'
    );
  });

  it("names the file when EPUBCHECK_PATH is wrong, including a directory", async () => {
    const { assertValidatorReady } = await load(directory);
    await expect(assertValidatorReady()).rejects.toThrow(
      `EPUBCheck was not found at ${directory}. Correct EPUBCHECK_PATH`
    );
  });

  it.each([
    ["absent", failure("ENOENT")],
    ["a macOS placeholder", { status: 1, stdout: "", stderr: "Unable to locate a Java Runtime." }],
  ])("explains how to install Java when it is %s, then checks again", async (_name, result) => {
    const { assertValidatorReady } = await load(jar);
    runBufferedProcess.mockResolvedValueOnce(result);
    await expect(assertValidatorReady()).rejects.toThrow("needs Java 17 or newer");
    await expect(assertValidatorReady()).resolves.toBeUndefined();
  });

  it("reports both problems at once", async () => {
    const { assertValidatorReady } = await load(path.join(directory, "absent.jar"), false);
    runBufferedProcess.mockResolvedValueOnce(failure("ENOENT"));
    await expect(assertValidatorReady()).rejects.toThrow(
      /EPUBCheck is not installed[^]*Java was not found/
    );
  });

  it("does not mistake a slow Java for a missing one", async () => {
    const { assertValidatorReady } = await load(jar);
    runBufferedProcess.mockResolvedValueOnce(failure("ETIMEDOUT"));
    await expect(assertValidatorReady()).resolves.toBeUndefined();
  });
});
