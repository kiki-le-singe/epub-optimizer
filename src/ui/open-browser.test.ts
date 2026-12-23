import { EventEmitter } from "node:events";
import { spawn } from "node:child_process";
import { expect, it, vi } from "vitest";
import { browserCommand, canOpenBrowser, openBrowser, type LaunchContext } from "./open-browser.js";

vi.mock("node:child_process", () => ({ spawn: vi.fn() }));

const terminal: LaunchContext = {
  host: "127.0.0.1",
  interactive: true,
  env: {},
  platform: "darwin",
};
it.each<[string, Partial<LaunchContext>, boolean]>([
  ["a Mac terminal", {}, true],
  ["a Windows terminal", { platform: "win32" }, true],
  ["a Linux desktop", { platform: "linux", env: { DISPLAY: ":0" } }, true],
  ["a Wayland desktop", { platform: "linux", env: { WAYLAND_DISPLAY: "wayland-0" } }, true],
  ["a Linux server", { platform: "linux" }, false],
  ["a container address", { host: "0.0.0.0" }, false],
  ["a script or service", { interactive: false }, false],
  ["continuous integration", { env: { CI: "true" } }, false],
  ["a remote shell", { env: { SSH_CONNECTION: "10.0.0.2 1 10.0.0.1 22" } }, false],
])("decides for %s", (_name, context, expected) => {
  expect(canOpenBrowser({ ...terminal, ...context })).toBe(expected);
});

it("uses the system opener of each platform without a shell", () => {
  const url = "http://127.0.0.1:8787";
  expect(browserCommand(url, "darwin", {})).toEqual(["/usr/bin/open", [url]]);
  expect(browserCommand(url, "linux", {})).toEqual(["xdg-open", [url]]);
  expect(browserCommand(url, "win32", { SystemRoot: "D:\\Windows" })).toEqual([
    "D:\\Windows\\System32\\rundll32.exe",
    ["url.dll,FileProtocolHandler", url],
  ]);
});

it("ignores a missing browser and does not keep the interface waiting", () => {
  const child = Object.assign(new EventEmitter(), { unref: vi.fn() });
  vi.mocked(spawn).mockReturnValue(child as never);
  openBrowser("http://127.0.0.1:8787", "linux", {});
  expect(spawn).toHaveBeenCalledWith("xdg-open", ["http://127.0.0.1:8787"], {
    stdio: "ignore",
    detached: true,
  });
  expect(child.unref).toHaveBeenCalledOnce();
  expect(() => child.emit("error", new Error("ENOENT"))).not.toThrow();
});
