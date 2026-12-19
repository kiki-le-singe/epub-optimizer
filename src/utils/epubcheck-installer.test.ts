import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buffer } from "node:stream/consumers";
import yazl from "yazl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installEpubcheck, readPinnedEpubcheck } from "./epubcheck-installer.js";

async function archive(files: Record<string, string>): Promise<Buffer> {
  const zip = new yazl.ZipFile();
  for (const [name, content] of Object.entries(files)) zip.addBuffer(Buffer.from(content), name);
  zip.end();
  return buffer(zip.outputStream as NodeJS.ReadableStream);
}

describe("EPUBCheck installer", () => {
  let packageRoot: string;
  let target: string;
  const release = {
    "epubcheck-9.8.7/epubcheck.jar": "new jar",
    "epubcheck-9.8.7/lib/dependency.jar": "library",
  };

  beforeEach(() => {
    packageRoot = fs.mkdtempSync(path.join(os.tmpdir(), "epubcheck-installer-"));
    target = path.join(packageRoot, "epubcheck");
    vi.stubEnv("EPUBCHECK_PATH", undefined);
    vi.spyOn(console, "log").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    fs.rmSync(packageRoot, { recursive: true, force: true });
  });

  function pin(content: Buffer): void {
    const sha256 = createHash("sha256").update(content).digest("hex");
    fs.mkdirSync(path.join(packageRoot, "scripts"), { recursive: true });
    fs.writeFileSync(
      path.join(packageRoot, "scripts", "install-epubcheck.sh"),
      `EPUBCHECK_VERSION="9.8.7"\nEPUBCHECK_SHA256="${sha256}"\n`
    );
  }
  const noStagingLeft = () =>
    expect(fs.readdirSync(packageRoot).filter((name) => name.startsWith("."))).toEqual([]);

  it("reads the version and checksum pinned in the real shell installer", async () => {
    const pinned = await readPinnedEpubcheck(path.resolve(import.meta.dirname, "../.."));
    expect(pinned.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(pinned.sha256).toHaveLength(64);
  });

  it("installs the verified release where the CLI looks by default", async () => {
    const content = await archive(release);
    pin(content);
    const download = vi.fn().mockResolvedValue(content);
    const jar = await installEpubcheck({ packageRoot, download });
    expect(download).toHaveBeenCalledWith(
      "https://github.com/w3c/epubcheck/releases/download/v9.8.7/epubcheck-9.8.7.zip"
    );
    expect(jar).toBe(path.join(target, "epubcheck.jar"));
    expect(fs.readFileSync(jar, "utf8")).toBe("new jar");
    expect(fs.readFileSync(path.join(target, "lib", "dependency.jar"), "utf8")).toBe("library");
    noStagingLeft();
  });

  it("replaces an earlier installation completely", async () => {
    const content = await archive(release);
    pin(content);
    fs.mkdirSync(target);
    fs.writeFileSync(path.join(target, "epubcheck.jar"), "old jar");
    fs.writeFileSync(path.join(target, "stale.jar"), "old library");
    await installEpubcheck({ packageRoot, download: async () => content });
    expect(fs.readdirSync(target).sort()).toEqual(["epubcheck.jar", "lib"]);
    noStagingLeft();
  });

  it.each([
    ["a checksum mismatch", async () => Buffer.from("tampered"), "checksum mismatch"],
    ["a failed download", async () => Promise.reject(new Error("offline")), "offline"],
  ])("keeps the earlier installation after %s", async (_name, download, message) => {
    pin(await archive(release));
    fs.mkdirSync(target);
    fs.writeFileSync(path.join(target, "epubcheck.jar"), "old jar");
    await expect(installEpubcheck({ packageRoot, download })).rejects.toThrow(message);
    expect(fs.readFileSync(path.join(target, "epubcheck.jar"), "utf8")).toBe("old jar");
    noStagingLeft();
  });

  it("refuses archive entries outside the release folder", async () => {
    const content = await archive({ ...release, "elsewhere/file": "unexpected" });
    pin(content);
    await expect(installEpubcheck({ packageRoot, download: async () => content })).rejects.toThrow(
      "unexpected EPUBCheck archive entry"
    );
    expect(fs.existsSync(target)).toBe(false);
    noStagingLeft();
  });

  it("never replaces an unrelated directory or a symbolic link", async () => {
    const content = await archive(release);
    pin(content);
    const download = vi.fn().mockResolvedValue(content);
    fs.mkdirSync(target);
    fs.writeFileSync(path.join(target, "notes.txt"), "mine");
    await expect(installEpubcheck({ packageRoot, download })).rejects.toThrow(
      "Refusing to replace"
    );
    expect(fs.readFileSync(path.join(target, "notes.txt"), "utf8")).toBe("mine");

    const elsewhere = path.join(packageRoot, "elsewhere");
    fs.renameSync(target, elsewhere);
    fs.writeFileSync(path.join(elsewhere, "epubcheck.jar"), "linked jar");
    fs.symlinkSync(elsewhere, target);
    await expect(installEpubcheck({ packageRoot, download })).rejects.toThrow(
      "Refusing to replace"
    );
    expect(download).not.toHaveBeenCalled();
  });

  it("stops when EPUBCHECK_PATH would take precedence", async () => {
    vi.stubEnv("EPUBCHECK_PATH", "/opt/epubcheck.jar");
    await expect(installEpubcheck({ packageRoot })).rejects.toThrow("Unset it");
  });

  it("downloads with fetch and retries a temporary failure", async () => {
    const content = await archive(release);
    pin(content);
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response("busy", { status: 503 }))
      .mockResolvedValueOnce(new Response(new Uint8Array(content)));
    vi.stubGlobal("fetch", fetch);
    await installEpubcheck({ packageRoot });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fs.existsSync(path.join(target, "epubcheck.jar"))).toBe(true);
  });
});
