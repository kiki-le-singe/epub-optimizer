import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("./cli.js", () => ({
  parseArguments: vi.fn().mockResolvedValue({
    input: "in.epub",
    output: "out.epub",
    temp: "/tmp/ep",
    clean: false,
    "jpg-quality": 70,
    jpgQuality: 70,
    "png-quality": 0.6,
    pngQuality: 0.6,
    fonts: false,
    "author-workflow": false,
    authorWorkflow: false,
    repair: false,
    strict: false,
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
    lang: "fr",
    _: [],
    $0: "epub-optimizer",
  }),
}));
vi.mock("./processors/epub-processor.js", () => ({
  processEpubContent: vi
    .fn()
    .mockImplementation(
      async (
        _args: unknown,
        options: { afterExtract?: (tempDir: string) => Promise<void> | void }
      ) => {
        await options.afterExtract?.("/tmp/ep");
        return { success: true, input: "in.epub", output: "out.epub" };
      }
    ),
}));
vi.mock("./utils/file-size.js", () => ({
  reportFileSizeComparison: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("./scripts/fix/index.js", () => ({
  runFixes: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("./scripts/ops/update-structure.js", () => ({
  runStructureUpdates: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("./scripts/create-epub.js", () => ({
  run: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("./scripts/validate-epub.js", () => ({
  runAsync: vi.fn(),
}));
vi.mock("fs-extra", () => ({
  default: { pathExists: vi.fn().mockResolvedValue(false) },
}));
vi.mock("./utils/temp-dir.js", () => ({
  TEMP_DIR_MARKER: ".marker",
  removeTempDir: vi.fn().mockResolvedValue("/tmp/ep"),
}));
vi.mock("./utils/output-transaction.js", () => ({
  assertDistinctInputOutput: vi.fn(),
  assertSafeOutputTarget: vi.fn().mockResolvedValue(undefined),
  assertSafeReportPath: vi.fn(),
  createCandidateOutputPath: vi.fn().mockResolvedValue("/tmp/candidate.epub"),
  commitCandidateOutput: vi.fn().mockResolvedValue(undefined),
  discardCandidateOutput: vi.fn().mockResolvedValue(undefined),
}));
const contentMetrics = {
  manifestItems: 3,
  spineItems: 1,
  contentDocuments: 2,
  images: 1,
  navigationEntries: 1,
  internalReferences: 5,
  missingReferences: 0,
  missingReferenceTargets: [],
};
vi.mock("./utils/epub-integrity.js", () => ({
  collectEpubContentMetrics: vi.fn().mockResolvedValue(contentMetrics),
  compareEpubContentMetrics: vi.fn().mockReturnValue({
    valid: true,
    checks: [],
    newMissingReferences: [],
    issues: [],
  }),
  assertEpubContentIntegrity: vi.fn(),
  assertReadingOrder: vi.fn(),
}));
vi.mock("./utils/author-text.js", () => ({
  prepareAuthorTextCheck: vi.fn().mockResolvedValue(vi.fn()),
}));
vi.mock("./utils/epub-text.js", () => ({
  collectEpubTextSnapshot: vi.fn().mockResolvedValue(new Map()),
  assertEpubTextPreserved: vi.fn(),
}));
vi.mock("./utils/author-workflow-config.js", () => ({
  loadAuthorWorkflowConfig: vi.fn().mockResolvedValue({ summaryHref: "chapter-2.xhtml" }),
}));
vi.mock("./utils/validator-setup.js", () => ({
  assertValidatorReady: vi.fn().mockResolvedValue(undefined),
  findJavaProblem: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("./utils/epubcheck-installer.js", () => ({
  installEpubcheck: vi.fn().mockResolvedValue("/pkg/epubcheck/epubcheck.jar"),
}));
vi.mock("./batch.js", () => ({ runBatch: vi.fn().mockResolvedValue({ success: true }) }));
vi.mock("./watch.js", () => ({ runWatch: vi.fn().mockResolvedValue({ failed: 0 }) }));
vi.mock("./utils/epub-doctor.js", () => ({
  runDoctor: vi.fn().mockResolvedValue(undefined),
}));

describe("pipeline orchestration", () => {
  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.clearAllMocks();
    vi.restoreAllMocks();
  });

  it("runs generic optimization without author workflow structure updates by default", async () => {
    const { main } = await import("./pipeline.js");
    const { processEpubContent } = await import("./processors/epub-processor.js");
    const { runFixes } = await import("./scripts/fix/index.js");
    const { runStructureUpdates } = await import("./scripts/ops/update-structure.js");
    const { run: createEPUBFile } = await import("./scripts/create-epub.js");
    const { runAsync: validateEPUB } = await import("./scripts/validate-epub.js");

    await main();

    expect(processEpubContent).toHaveBeenCalledTimes(1);
    expect(processEpubContent).toHaveBeenCalledWith(
      expect.objectContaining({ temp: "/tmp/ep" }),
      expect.objectContaining({ afterExtract: expect.any(Function) })
    );
    expect(runFixes).not.toHaveBeenCalled();
    expect(runStructureUpdates).not.toHaveBeenCalled();
    expect(createEPUBFile).toHaveBeenCalledWith({
      tempDir: "/tmp/ep",
      output: "/tmp/candidate.epub",
      sourceEpub: "in.epub",
    });
    expect(validateEPUB).toHaveBeenCalledWith(
      expect.objectContaining({ output: "/tmp/candidate.epub", strict: false })
    );
  });

  it("runs author workflow structure updates when --author-workflow is set", async () => {
    const { parseArguments } = await import("./cli.js");
    vi.mocked(parseArguments).mockResolvedValueOnce({
      input: "in.epub",
      output: "out.epub",
      temp: "/tmp/ep",
      clean: false,
      "jpg-quality": 70,
      jpgQuality: 70,
      "png-quality": 0.6,
      pngQuality: 0.6,
      fonts: false,
      "author-workflow": true,
      authorWorkflow: true,
      repair: true,
      strict: false,
      profile: false,
      preset: "author",
      "max-image-dim": 1600,
      maxImageDim: 1600,
      "convert-png": true,
      convertPng: true,
      "lazy-loading": true,
      lazyLoading: true,
      lossless: false,
      doctor: false,
      inspect: false,
      lang: "fr",
      _: [],
      $0: "epub-optimizer",
    });

    const { main } = await import("./pipeline.js");
    const { runFixes } = await import("./scripts/fix/index.js");
    const { runStructureUpdates } = await import("./scripts/ops/update-structure.js");

    await main();

    expect(runFixes).toHaveBeenCalledWith({ tempDir: "/tmp/ep", strict: false });
    expect(runStructureUpdates).toHaveBeenCalledWith({
      tempDir: "/tmp/ep",
      lang: "fr",
      strict: false,
      authorConfig: { summaryHref: "chapter-2.xhtml" },
    });
  });

  it("invokes cleanup when --clean is set", async () => {
    const { parseArguments } = await import("./cli.js");
    vi.mocked(parseArguments).mockResolvedValueOnce({
      input: "in.epub",
      output: "out.epub",
      temp: "/tmp/ep",
      clean: true,
      "jpg-quality": 70,
      jpgQuality: 70,
      "png-quality": 0.6,
      pngQuality: 0.6,
      fonts: false,
      "author-workflow": false,
      authorWorkflow: false,
      repair: false,
      strict: false,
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
      lang: "fr",
      _: [],
      $0: "epub-optimizer",
    });

    const { main } = await import("./pipeline.js");
    const { removeTempDir } = await import("./utils/temp-dir.js");

    await main();

    expect(removeTempDir).toHaveBeenCalledWith("/tmp/ep", {
      inputPath: "in.epub",
      outputPath: "out.epub",
    });
  });

  it.each([
    [true, false],
    [false, true],
  ])("ends with the optimized book's path (clean: %s)", async (clean, mentionsTemp) => {
    const { parseArguments } = await import("./cli.js");
    vi.mocked(parseArguments).mockResolvedValueOnce({ ...(await parseArguments()), clean });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});

    const { main } = await import("./pipeline.js");
    await main();

    const lines = log.mock.calls.flat().join("\n").trim().split("\n");
    expect(lines.at(-1)).toBe("✅ Optimized book: out.epub");
    expect(lines.join("\n").includes("Temporary files were kept in '/tmp/ep'")).toBe(mentionsTemp);
  });

  it("runs doctor mode without creating a candidate output", async () => {
    const { parseArguments } = await import("./cli.js");
    vi.mocked(parseArguments).mockResolvedValueOnce({
      input: "in.epub",
      output: "out.epub",
      temp: "/tmp/ep",
      clean: false,
      "jpg-quality": 70,
      jpgQuality: 70,
      "png-quality": 0.6,
      pngQuality: 0.6,
      fonts: false,
      "author-workflow": false,
      authorWorkflow: false,
      repair: false,
      strict: false,
      profile: false,
      preset: "balanced",
      "max-image-dim": 1600,
      maxImageDim: 1600,
      "convert-png": true,
      convertPng: true,
      "lazy-loading": false,
      lazyLoading: false,
      lossless: false,
      doctor: true,
      inspect: false,
      lang: "fr",
      _: [],
      $0: "epub-optimizer",
    });
    const { main } = await import("./pipeline.js");
    const { runDoctor } = await import("./utils/epub-doctor.js");
    const { processEpubContent } = await import("./processors/epub-processor.js");
    const { createCandidateOutputPath } = await import("./utils/output-transaction.js");

    await main();

    expect(runDoctor).toHaveBeenCalledWith({ input: "in.epub", reportJson: undefined });
    expect(processEpubContent).not.toHaveBeenCalled();
    expect(createCandidateOutputPath).not.toHaveBeenCalled();
  });

  it("stops before any processing when the validator cannot run", async () => {
    const { assertValidatorReady } = await import("./utils/validator-setup.js");
    const { processEpubContent } = await import("./processors/epub-processor.js");
    const { createCandidateOutputPath } = await import("./utils/output-transaction.js");
    vi.mocked(assertValidatorReady).mockRejectedValueOnce(new Error("EPUBCheck is not installed."));
    const onReport = vi.fn();

    const { parseArguments } = await import("./cli.js");
    const { runOptimization } = await import("./optimization.js");
    await expect(runOptimization(await parseArguments(), { onReport })).rejects.toThrow(
      "EPUBCheck is not installed."
    );

    expect(processEpubContent).not.toHaveBeenCalled();
    expect(createCandidateOutputPath).not.toHaveBeenCalled();
    expect(onReport).toHaveBeenCalledWith(
      expect.objectContaining({
        success: false,
        error: "EPUBCheck is not installed.",
        validation: {
          source: "unavailable",
          exitCode: null,
          messages: [],
          diagnosticsError: "EPUBCheck is not installed.",
        },
      })
    );
  });

  it.each([
    ["batch", { batch: "books", outputDir: "out" }],
    ["watch", { watch: "inbox", outputDir: "out" }],
  ])("checks the validator once before starting %s mode", async (_mode, options) => {
    const { parseArguments } = await import("./cli.js");
    const { assertValidatorReady } = await import("./utils/validator-setup.js");
    const { runBatch } = await import("./batch.js");
    const { runWatch } = await import("./watch.js");
    const args = { ...(await parseArguments()), ...options };
    vi.mocked(parseArguments).mockResolvedValueOnce(args);
    vi.mocked(assertValidatorReady).mockRejectedValueOnce(new Error("Java was not found."));

    const { main } = await import("./pipeline.js");
    await expect(main()).rejects.toThrow("Java was not found.");

    expect(runBatch).not.toHaveBeenCalled();
    expect(runWatch).not.toHaveBeenCalled();
  });

  it("tells the local interface about a folder, and no other program", async () => {
    const { parseArguments } = await import("./cli.js");
    const { assertValidatorReady } = await import("./utils/validator-setup.js");
    const { runBatch } = await import("./batch.js");
    const args = { ...(await parseArguments()), batch: "books", outputDir: "out" };
    const { main } = await import("./pipeline.js");
    const original = Object.getOwnPropertyDescriptor(process, "send");
    const send = vi.fn((_message: unknown, done: () => void) => done());
    Object.defineProperty(process, "send", { configurable: true, value: send });
    try {
      for (const channel of ["", "ipc"]) {
        vi.stubEnv("EPUB_OPTIMIZER_PROGRESS", channel);
        vi.mocked(parseArguments).mockResolvedValueOnce(args).mockResolvedValueOnce(args);
        vi.mocked(runBatch).mockImplementationOnce(async (_args, options) => {
          options?.onBook?.({ name: "a.epub", state: "running" });
          return { success: true } as Awaited<ReturnType<typeof runBatch>>;
        });
        await main();
        vi.mocked(assertValidatorReady).mockRejectedValueOnce(new Error("Java was not found."));
        await expect(main()).rejects.toThrow("Java was not found.");
        expect(send.mock.calls.map(([message]) => message)).toEqual(
          channel ? [{ name: "a.epub", state: "running" }, { error: "Java was not found." }] : []
        );
      }
    } finally {
      vi.unstubAllEnvs();
      if (original) Object.defineProperty(process, "send", original);
      else Reflect.deleteProperty(process, "send");
    }
  });

  it("installs EPUBCheck without optimizing and mentions a missing Java", async () => {
    const { parseArguments } = await import("./cli.js");
    const { installEpubcheck } = await import("./utils/epubcheck-installer.js");
    const { findJavaProblem } = await import("./utils/validator-setup.js");
    const { processEpubContent } = await import("./processors/epub-processor.js");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.mocked(parseArguments).mockResolvedValueOnce({
      ...(await parseArguments()),
      installEpubcheck: true,
    });
    vi.mocked(findJavaProblem).mockResolvedValueOnce("Java was not found.");

    const { main } = await import("./pipeline.js");
    await main();

    expect(installEpubcheck).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("Java was not found."));
    expect(processEpubContent).not.toHaveBeenCalled();
  });

  it("shows how to run the command when no file is given and the default is absent", async () => {
    const { parseArguments } = await import("./cli.js");
    const { processEpubContent } = await import("./processors/epub-processor.js");
    vi.mocked(parseArguments).mockResolvedValueOnce({
      ...(await parseArguments()),
      defaultInput: true,
    });

    const { main } = await import("./pipeline.js");
    await expect(main()).rejects.toThrow(/No EPUB file given[\s\S]*epub-optimizer book\.epub/);

    expect(processEpubContent).not.toHaveBeenCalled();
  });

  it("still optimizes the default file name when that file exists", async () => {
    const { default: fs } = await import("fs-extra");
    const { parseArguments } = await import("./cli.js");
    const { processEpubContent } = await import("./processors/epub-processor.js");
    vi.mocked(parseArguments).mockResolvedValueOnce({
      ...(await parseArguments()),
      defaultInput: true,
    });
    vi.mocked(fs.pathExists).mockResolvedValueOnce(true as unknown as void);

    const { main } = await import("./pipeline.js");
    await main();

    expect(processEpubContent).toHaveBeenCalledOnce();
  });

  it.each([
    ["mentions kept temporary files only when they exist", true],
    ["claims no kept temporary files when extraction never started", false],
  ])("%s, and leaves the error itself to the caller", async (_name, extracted) => {
    const { default: fs } = await import("fs-extra");
    const { processEpubContent } = await import("./processors/epub-processor.js");
    vi.mocked(processEpubContent).mockRejectedValueOnce(new Error("Input file not found: x.epub"));
    vi.mocked(fs.pathExists).mockResolvedValueOnce(extracted as unknown as void);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    const { main } = await import("./pipeline.js");
    await expect(main()).rejects.toThrow("Input file not found: x.epub");

    const printed = error.mock.calls.flat().join("\n");
    expect(printed.includes("Temporary files were kept")).toBe(extracted);
    expect(printed).not.toContain("Input file not found");
  });

  it("does not publish the output when candidate validation fails", async () => {
    const { runAsync: validateEPUB } = await import("./scripts/validate-epub.js");
    const { commitCandidateOutput, discardCandidateOutput } =
      await import("./utils/output-transaction.js");
    vi.mocked(validateEPUB).mockImplementationOnce(() => {
      throw new Error("invalid candidate");
    });

    const { main } = await import("./pipeline.js");
    await expect(main()).rejects.toThrow("invalid candidate");

    expect(commitCandidateOutput).not.toHaveBeenCalled();
    expect(discardCandidateOutput).toHaveBeenCalledWith("/tmp/candidate.epub");
  });

  it("does not create or publish a candidate when before/after integrity fails", async () => {
    const { assertEpubContentIntegrity } = await import("./utils/epub-integrity.js");
    const { run: createEPUBFile } = await import("./scripts/create-epub.js");
    const { commitCandidateOutput } = await import("./utils/output-transaction.js");
    vi.mocked(assertEpubContentIntegrity).mockImplementationOnce(() => {
      throw new Error("content regression");
    });

    const { main } = await import("./pipeline.js");
    await expect(main()).rejects.toThrow("content regression");

    expect(createEPUBFile).not.toHaveBeenCalled();
    expect(commitCandidateOutput).not.toHaveBeenCalled();
  });

  it("checks text preservation before the author workflow and blocks publication on a change", async () => {
    const { parseArguments } = await import("./cli.js");
    vi.mocked(parseArguments).mockResolvedValueOnce({
      ...(await parseArguments()),
      preset: "author",
      "author-workflow": true,
      authorWorkflow: true,
      repair: true,
    });
    const { assertEpubTextPreserved } = await import("./utils/epub-text.js");
    const { runFixes } = await import("./scripts/fix/index.js");
    const { runStructureUpdates } = await import("./scripts/ops/update-structure.js");
    const { run: createEPUBFile } = await import("./scripts/create-epub.js");
    vi.mocked(assertEpubTextPreserved).mockImplementationOnce(() => {
      throw new Error("text changed");
    });

    const { main } = await import("./pipeline.js");
    await expect(main()).rejects.toThrow("text changed");

    expect(runFixes).toHaveBeenCalled();
    expect(runStructureUpdates).not.toHaveBeenCalled();
    expect(createEPUBFile).not.toHaveBeenCalled();
  });
});
