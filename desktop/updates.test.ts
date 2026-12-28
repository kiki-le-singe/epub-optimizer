import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  downloadPage,
  findNewVersion,
  installableVersion,
  installerName,
  isNewer,
  LATEST_RELEASE,
  nextWeek,
  readUpdateSettings,
  saveUpdateSettings,
  shouldCheck,
  tomorrow,
} from "./updates.js";

const release = (changes: object = {}) => ({
  tag_name: "v3.35.0",
  draft: false,
  prerelease: false,
  assets: [{ name: "release-image.json" }, { name: installerName("arm64") }],
  ...changes,
});
const now = Date.UTC(2026, 11, 28);
const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true });
});

it.each([
  ["3.34.1", "3.34.0", true],
  ["3.35.0", "3.34.9", true],
  ["4.0.0", "3.99.99", true],
  ["3.10.0", "3.9.0", true],
  ["3.34.0", "3.34.0", false],
  ["3.33.9", "3.34.0", false],
  ["3.34.0", "3.34.0-rc.1", true],
  ["3.33.0", "3.34.0-rc.1", false],
  ["3.35.0-rc.1", "3.34.0", false],
  ["latest", "3.34.0", false],
])("compares %s with the installed %s", (candidate, current, expected) => {
  expect(isNewer(candidate, current)).toBe(expected);
});

describe("releases", () => {
  it("accepts a published release with the installer of this kind of Mac", () => {
    expect(installableVersion(release(), "arm64")).toBe("3.35.0");
    expect(installableVersion(release(), "x64")).toBeUndefined();
  });
  it.each([
    release({ draft: true }),
    release({ prerelease: true }),
    release({ assets: [] }),
    release({ assets: undefined }),
    release({ tag_name: "v3.35.0/../../other" }),
    release({ tag_name: 3 }),
    null,
    "text",
  ])("ignores an unsuitable answer", (answer) => {
    expect(installableVersion(answer, "arm64")).toBeUndefined();
  });
  it("only opens the pages of this project", () => {
    expect(downloadPage("3.35.0")).toBe(
      "https://github.com/kiki-le-singe/epub-optimizer/releases/tag/v3.35.0"
    );
  });
});

describe("search for a new version", () => {
  it("asks GitHub without cookies nor anything about the user", async () => {
    const request = vi.fn(async (_url: string, _init: RequestInit) => Response.json(release()));
    expect(await findNewVersion("3.34.0", "arm64", request)).toBe("3.35.0");
    expect(request).toHaveBeenCalledTimes(1);
    const [url, init] = request.mock.calls[0]!;
    expect(url).toBe(LATEST_RELEASE);
    expect(init).toMatchObject({ credentials: "omit" });
    expect(init.headers).toEqual({ Accept: "application/vnd.github+json" });
    expect(init.body).toBeUndefined();
  });
  it("finds nothing when the installed version is the latest", async () => {
    const request = async () => Response.json(release());
    expect(await findNewVersion("3.35.0", "arm64", request)).toBeUndefined();
  });
  it("reports a refused or unreadable answer", async () => {
    const refused = async () => new Response("limit", { status: 403 });
    await expect(findNewVersion("3.34.0", "arm64", refused)).rejects.toThrow("403");
    await expect(
      findNewVersion("3.34.0", "arm64", async () => new Response("<html>"))
    ).rejects.toThrow();
  });
});

describe("moment of the search", () => {
  it("searches once a day, or a week after 'Later'", () => {
    const day = tomorrow(now) - now;
    expect(shouldCheck({ atStart: true, next: 0 }, now)).toBe(true);
    expect(shouldCheck({ atStart: true, next: tomorrow(now) }, now + day - 1)).toBe(false);
    expect(shouldCheck({ atStart: true, next: tomorrow(now) }, now + day)).toBe(true);
    expect(shouldCheck({ atStart: true, next: nextWeek(now) }, now + 6 * day)).toBe(false);
    expect(shouldCheck({ atStart: true, next: nextWeek(now) }, now + 7 * day)).toBe(true);
  });
  it("never searches by itself when the user turned it off", () => {
    expect(shouldCheck({ atStart: false, next: 0 }, now)).toBe(false);
  });
  it("is not blocked by a date saved while the clock was wrong", () => {
    expect(shouldCheck({ atStart: true, next: now + 1000 * nextWeek(0) }, now)).toBe(true);
  });
  it("keeps the choice of the user, and starts again from a damaged file", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "epub-desktop-updates-"));
    roots.push(root);
    const file = path.join(root, "updates.json");
    expect(await readUpdateSettings(file)).toEqual({ atStart: true, next: 0 });
    await saveUpdateSettings(file, { atStart: false, next: 5 });
    expect(await readUpdateSettings(file)).toEqual({ atStart: false, next: 5 });
    for (const damaged of ["", "null", "[]", '{"next":"soon"}']) {
      await fs.writeFile(file, damaged);
      expect(await readUpdateSettings(file)).toEqual({ atStart: true, next: 0 });
    }
  });
});
