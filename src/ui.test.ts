import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { main } from "./ui.js";
import { canOpenBrowser, openBrowser } from "./ui/open-browser.js";
import { startLocalUi } from "./ui/server.js";

vi.mock("./ui/server.js", () => ({ startLocalUi: vi.fn() }));
vi.mock("./ui/open-browser.js", () => ({ canOpenBrowser: vi.fn(), openBrowser: vi.fn() }));

const argv = process.argv;
let printed: string[];
const start = async (...flags: string[]) => {
  process.argv = ["node", "ui", ...flags];
  await main();
};
beforeEach(() => {
  printed = [];
  vi.spyOn(console, "log").mockImplementation((text: string) => void printed.push(text));
  // Signal handlers would outlive the test.
  vi.spyOn(process, "once").mockReturnThis();
  vi.mocked(canOpenBrowser).mockReturnValue(true);
  vi.mocked(startLocalUi).mockResolvedValue({
    url: "http://127.0.0.1:8787",
    close: async () => {},
  } as never);
});
afterEach(() => {
  process.argv = argv;
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

it("prints the address, then opens the browser", async () => {
  await start();
  expect(printed[0]).toContain("http://127.0.0.1:8787");
  expect(printed[1]).toContain("Opening your browser");
  expect(openBrowser).toHaveBeenCalledExactlyOnceWith("http://127.0.0.1:8787");
});

it.each([["--no-open"], ["--host=0.0.0.0"]])("only prints the address with %s", async (flag) => {
  vi.mocked(canOpenBrowser).mockImplementation(({ host }) => host === "127.0.0.1");
  await start(flag);
  expect(printed).toHaveLength(1);
  expect(openBrowser).not.toHaveBeenCalled();
});

it("does not open a browser when the interface cannot start or only shows its help", async () => {
  vi.mocked(startLocalUi).mockRejectedValue(new Error("address in use"));
  await expect(start()).rejects.toThrow("address in use");
  await start("--help");
  expect(printed.join("\n")).toContain("--no-open");
  expect(openBrowser).not.toHaveBeenCalled();
});
