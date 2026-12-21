import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import os from "node:os";
import path from "node:path";
import fs from "fs-extra";
import { optimizeEPUB } from "./index.js";
import type { Args } from "./types.js";
import { runAsync as validateEPUB } from "./scripts/validate-epub.js";
import { assertValidatorReady } from "./utils/validator-setup.js";
import type { PipelineReport } from "./utils/run-report.js";

vi.mock("./scripts/validate-epub.js", () => ({ runAsync: vi.fn() }));
vi.mock("./utils/validator-setup.js", () => ({ assertValidatorReady: vi.fn() }));

let root: string;
let input: string;
const BOOK = Buffer.from("PK fake epub bytes");

function args(extra: Partial<Args> = {}): Args {
  return {
    input,
    output: path.join(root, "book_opt.epub"),
    temp: path.join(root, "temp"),
    clean: true,
    "jpg-quality": 80,
    jpgQuality: 80,
    "png-quality": 0.6,
    pngQuality: 0.6,
    fonts: false,
    "author-workflow": false,
    authorWorkflow: false,
    repair: false,
    strict: true,
    profile: false,
    preset: "balanced",
    "max-image-dim": 1600,
    maxImageDim: 1600,
    "convert-png": true,
    convertPng: true,
    "lazy-loading": false,
    lazyLoading: false,
    lossless: false,
    doctor: false,
    inspect: false,
    lang: "en",
    validateOnly: true,
    "validate-only": true,
    validationTimeout: 1234,
    _: [],
    $0: "epub-optimizer",
    ...extra,
  } as Args;
}

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "epub-validate-only-"));
  input = path.join(root, "book.epub");
  await fs.writeFile(input, BOOK);
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.mocked(assertValidatorReady).mockReset().mockResolvedValue(undefined);
  vi.mocked(validateEPUB)
    .mockReset()
    .mockImplementation(async (options) => {
      options?.onReport?.({
        source: "json",
        exitCode: 0,
        messages: [],
        totals: { fatals: 0, errors: 0, warnings: 0, infos: 0 },
      });
    });
});

afterEach(async () => {
  vi.restoreAllMocks();
  await fs.remove(root);
});

async function untouched() {
  expect(await fs.readFile(input)).toEqual(BOOK);
  expect((await fs.readdir(root)).filter((name) => name !== "report.json")).toEqual(["book.epub"]);
}

describe("--validate-only", () => {
  it("validates the input itself and writes only the JSON report", async () => {
    const reportJson = path.join(root, "report.json");
    let reported: PipelineReport | undefined;
    await optimizeEPUB(args({ reportJson }), { onReport: (report) => (reported = report) });
    expect(validateEPUB).toHaveBeenCalledWith(
      expect.objectContaining({ output: input, strict: true, timeoutMs: 1234 })
    );
    const report = await fs.readJson(reportJson);
    expect(report).toMatchObject({
      mode: "validate-only",
      input,
      output: input,
      success: true,
      validation: { totals: { errors: 0, warnings: 0 } },
    });
    expect(report.steps.map((step: { name: string }) => step.name)).toEqual(["Validate EPUB"]);
    expect(reported?.success).toBe(true);
    await untouched();
  });

  it("fails with the EPUBCheck result and records it", async () => {
    const reportJson = path.join(root, "report.json");
    vi.mocked(validateEPUB).mockImplementationOnce(async (options) => {
      options?.onReport?.({
        source: "json",
        exitCode: 1,
        messages: [],
        totals: { fatals: 0, errors: 2, warnings: 0, infos: 0 },
      });
      throw new Error("EPUBCheck validation failed");
    });
    await expect(optimizeEPUB(args({ reportJson }))).rejects.toThrow("EPUBCheck validation failed");
    expect(await fs.readJson(reportJson)).toMatchObject({
      mode: "validate-only",
      success: false,
      validation: { totals: { errors: 2 } },
    });
    await untouched();
  });

  it("refuses a JSON report that would overwrite the input", async () => {
    await expect(optimizeEPUB(args({ reportJson: input }))).rejects.toThrow(
      /different from the input/
    );
    expect(validateEPUB).not.toHaveBeenCalled();
    await untouched();
  });

  it("refuses HTML reports and --doctor through the API", async () => {
    await expect(optimizeEPUB(args({ reportHtml: path.join(root, "r.html") }))).rejects.toThrow(
      /optimization runs only/
    );
    await expect(optimizeEPUB(args({ doctor: true }))).rejects.toThrow(/--doctor/);
    expect(validateEPUB).not.toHaveBeenCalled();
    await untouched();
  });

  it("reports a missing input without running EPUBCheck", async () => {
    await fs.remove(input);
    await expect(optimizeEPUB(args())).rejects.toThrow(/Input file not found/);
    expect(validateEPUB).not.toHaveBeenCalled();
  });
});
