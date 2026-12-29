import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseArguments } from "./cli.js";

const originalArgv = process.argv;
afterEach(() => {
  vi.restoreAllMocks();
  process.argv = originalArgv;
});

describe("CLI options", () => {
  it("defaults to replacement and accepts --no-overwrite", async () => {
    process.argv = ["node", "epub-optimizer", "book.epub"];
    expect((await parseArguments()).overwrite).toBe(true);
    process.argv.push("--no-overwrite");
    expect((await parseArguments()).overwrite).toBe(false);
  });
  it("reads the same options when the desktop application runs the command line", async () => {
    // yargs skips one argument less there, and took the script itself for a second book.
    const versions = Object.getOwnPropertyDescriptor(process, "versions")!;
    Object.defineProperty(process, "versions", {
      ...versions,
      value: { ...process.versions, electron: "45.8.2" },
    });
    try {
      process.argv = ["EPUB Optimizer", "/app/dist/src/pipeline.js", "-i", "input.epub", "--clean"];
      expect(await parseArguments()).toMatchObject({ input: "input.epub", clean: true });
    } finally {
      Object.defineProperty(process, "versions", versions);
    }
  });
  it("uses distinct temporary paths for independent default invocations", async () => {
    process.argv = ["node", "epub-optimizer"];
    const first = await parseArguments();
    const second = await parseArguments();
    expect(first.temp).toMatch(/^temp_epub-/);
    expect(second.temp).not.toBe(first.temp);
    expect(first.pngBackground).toBeUndefined();
  });
  it("accepts the book directly and writes the result beside it by default", async () => {
    const book = path.join("my books", "1984.epub");
    process.argv = ["node", "epub-optimizer", "--clean", book];
    expect(await parseArguments()).toMatchObject({
      input: book,
      output: path.join("my books", "1984_opt.epub"),
      defaultInput: false,
      clean: true,
    });
    process.argv = ["node", "epub-optimizer", book, "-o", "chosen.epub"];
    expect((await parseArguments()).output).toBe("chosen.epub");
  });
  it.each([
    [["book.epub"], true],
    [["--batch", "books", "--output-dir", "out"], true],
    [["book.epub", "--no-clean"], false],
    [["book.epub", "-t", "work"], false],
    [["book.epub", "--temp=work"], false],
    [["book.epub", "--temp", "work", "--clean"], true],
  ])("resolves temporary file cleanup for %j to %s", async (flags, clean) => {
    process.argv = ["node", "epub-optimizer", ...flags];
    expect((await parseArguments()).clean).toBe(clean);
  });
  it("treats everything after a bare -- as a file name", async () => {
    process.argv = ["node", "epub-optimizer", "--", "-o-odd.epub"];
    expect(await parseArguments()).toMatchObject({
      input: "-o-odd.epub",
      output: "-o-odd_opt.epub",
    });
  });
  it("keeps the documented default names for existing commands", async () => {
    process.argv = ["node", "epub-optimizer"];
    expect(await parseArguments()).toMatchObject({
      input: "mybook.epub",
      output: "mybook_opt.epub",
      defaultInput: true,
    });
    process.argv = ["node", "epub-optimizer", "-i", "book.epub"];
    expect(await parseArguments()).toMatchObject({
      input: "book.epub",
      output: "mybook_opt.epub",
      defaultInput: false,
    });
  });
  it.each([
    [["--watch", "in", "--output-dir", "out", "--no-overwrite"], "unavailable"],
    [["--storage", "out", "--no-overwrite"], "unavailable"],
    [["My", "Book.epub"], "Only one EPUB can be given"],
    [["-i", "My", "Book.epub"], "Unexpected: Book.epub"],
    [["book.epub", "--batch", "books", "--output-dir", "out"], "cannot be combined"],
    [["book.epub", "--storage", "out"], "cannot be combined"],
    [["book.epub", "--presett", "lossless"], "Unknown argument: presett"],
  ])("explains %j briefly instead of printing the whole help", async (flags, message) => {
    vi.spyOn(process, "exit").mockImplementation(() => {
      throw new Error("Rejected arguments");
    });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    process.argv = ["node", "epub-optimizer", ...flags];
    await expect(parseArguments()).rejects.toThrow("Rejected arguments");
    const printed = error.mock.calls.flat().join("\n");
    expect(printed).toContain(message);
    expect(printed).toContain("--help");
    expect(printed).not.toContain("Options:");
  });
  it("normalizes an explicit PNG background and carries it into batch options", async () => {
    process.argv = [
      "node",
      "epub-optimizer",
      "--png-background",
      "#AaBBcC",
      "--batch",
      "books",
      "--output-dir",
      "optimized",
    ];
    const args = await parseArguments();
    expect(args.pngBackground).toBe("#aabbcc");
    expect(args["png-background"]).toBe("#aabbcc");
    expect(args.convertPng).toBe(true);
  });
  it.each(["red", "#fff", "#ffffff00", "#12345g", ""])(
    "rejects invalid or non-opaque PNG background %j",
    async (color) => {
      process.argv = ["node", "epub-optimizer", "--png-background", color];
      await expect(parseArguments()).rejects.toThrow("#RRGGBB");
    }
  );
  it.each([["--preset", "lossless"], ["--no-convert-png"], ["--doctor"]])(
    "rejects conflicting background options %j",
    async (...flags) => {
      process.argv = ["node", "epub-optimizer", "--png-background", "#ffffff", ...flags];
      await expect(parseArguments()).rejects.toThrow(/lossless|conversion|doctor/);
    }
  );

  it("defaults the image quality guard and rejects thresholds outside 0-1", async () => {
    process.argv = ["node", "epub-optimizer"];
    expect((await parseArguments()).minImageSsim).toBe(0.85);
    process.argv = ["node", "epub-optimizer", "--min-image-ssim", "0"];
    expect((await parseArguments()).minImageSsim).toBe(0);
    const errors: string[] = [];
    vi.spyOn(process, "exit").mockImplementation(() => {
      throw new Error("Rejected threshold");
    });
    vi.spyOn(console, "error").mockImplementation((message: unknown) => {
      errors.push(String(message));
    });
    for (const value of ["1.2", "-0.5", "high"]) {
      process.argv = ["node", "epub-optimizer", `--min-image-ssim=${value}`];
      await expect(parseArguments()).rejects.toThrow("Rejected threshold");
    }
    expect(
      errors.filter((line) => line.includes("--min-image-ssim must be between 0 and 1."))
    ).toHaveLength(3);
  });

  it("keeps WebP conversion opt-in and refuses it with the lossless preset", async () => {
    process.argv = ["node", "epub-optimizer"];
    expect((await parseArguments()).convertWebp).toBe(false);
    process.argv = ["node", "epub-optimizer", "--convert-webp"];
    const enabled = await parseArguments();
    expect([enabled.convertWebp, enabled["convert-webp"]]).toEqual([true, true]);
    process.argv = ["node", "epub-optimizer", "--convert-webp", "--preset", "lossless"];
    await expect(parseArguments()).rejects.toThrow(
      "--convert-webp cannot be combined with the lossless preset."
    );
  });

  it("keeps black-and-white images opt-in, from the command line or a settings file", async () => {
    process.argv = ["node", "epub-optimizer"];
    expect((await parseArguments()).grayscale).toBe(false);
    process.argv = ["node", "epub-optimizer", "--grayscale", "--convert-webp"];
    expect(await parseArguments()).toMatchObject({ grayscale: true, convertWebp: true });
    process.argv = ["node", "epub-optimizer", "--grayscale", "--preset", "lossless"];
    await expect(parseArguments()).rejects.toThrow(
      "--grayscale cannot be combined with the lossless preset."
    );
  });

  it("offers PNG recompression with the lossless preset only", async () => {
    process.argv = ["node", "epub-optimizer", "--preset", "lossless"];
    expect((await parseArguments()).recompressPng).toBe(false);
    process.argv.push("--recompress-png");
    const enabled = await parseArguments();
    expect([enabled.recompressPng, enabled["recompress-png"]]).toEqual([true, true]);
    process.argv = ["node", "epub-optimizer", "--recompress-png"];
    await expect(parseArguments()).rejects.toThrow("--recompress-png requires the lossless preset");
  });

  it("preserves an explicit destination and resolves the validation deadline", async () => {
    process.argv = [
      "node",
      "epub-optimizer",
      "--temp",
      "chosen-temp",
      "--validation-timeout",
      "300000",
      "--preset",
      "lossless",
      "--strict",
      "--image-concurrency",
      "2",
    ];
    const args = await parseArguments();
    expect(args.temp).toBe("chosen-temp");
    expect(args.validationTimeout).toBe(300000);
    expect(args.strict).toBe(true);
    expect(args.imageConcurrency).toBe(2);
    expect(args.lossless).toBe(true);
    expect(args.convertPng).toBe(false);
  });
  it("accepts a standalone HTML report alongside JSON", async () => {
    process.argv = [
      "node",
      "epub-optimizer",
      "--report-html",
      "reports/book.html",
      "--report-json",
      "reports/book.json",
    ];
    const args = await parseArguments();
    expect(args.reportHtml).toBe("reports/book.html");
    expect(args.reportJson).toBe("reports/book.json");
  });
  it("parses batch directories without changing per-book preset settings", async () => {
    process.argv = [
      "node",
      "epub-optimizer",
      "--batch",
      "books",
      "--output-dir",
      "optimized",
      "--preset",
      "lossless",
      "--clean",
    ];
    const args = await parseArguments();
    expect(args.batch).toBe("books");
    expect(args.outputDir).toBe("optimized");
    expect(args.lossless).toBe(true);
    expect(args.clean).toBe(true);
  });
  it("parses watch settings without enabling modifying passes", async () => {
    process.argv = [
      "node",
      "epub-optimizer",
      "--watch",
      "inbox",
      "--output-dir",
      "out",
      "--watch-settle-ms",
      "5000",
    ];
    const args = await parseArguments();
    expect(args.watch).toBe("inbox");
    expect(args.outputDir).toBe("out");
    expect(args.watchSettleMs).toBe(5000);
    expect(args.authorWorkflow).toBe(false);
    expect(args.repair).toBe(false);
  });
});

it("parses a storage preview independently of optimization paths", async () => {
  process.argv = [
    "node",
    "tool",
    "--storage",
    "out",
    "--storage-plan",
    "preview.json",
    "--keep-revisions",
    "1",
  ];
  const args = await parseArguments();
  expect(args.storage).toBe("out");
  expect(args.storagePlan).toBe("preview.json");
  expect(args.keepRevisions).toBe(1);
});
it.each([
  ["--input", "book.epub"],
  ["--watch", "inbox", "--output-dir", "out"],
  ["--apply-storage-plan", "plan.json"],
  ["--report-json", "report.json"],
])("rejects ambiguous storage flags %j", async (...flags) => {
  vi.spyOn(process, "exit").mockImplementation(() => {
    throw new Error("Rejected incompatible flags");
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
  process.argv = ["node", "tool", "--storage", "out", ...flags];
  await expect(parseArguments()).rejects.toThrow("Rejected incompatible flags");
});

it("accepts --install-epubcheck alone and rejects it with other options", async () => {
  process.argv = ["node", "tool", "--install-epubcheck"];
  expect((await parseArguments()).installEpubcheck).toBe(true);

  vi.spyOn(process, "exit").mockImplementation(() => {
    throw new Error("Rejected incompatible flags");
  });
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  process.argv = ["node", "tool", "--install-epubcheck", "-i", "book.epub"];
  await expect(parseArguments()).rejects.toThrow("Rejected incompatible flags");
  expect(error.mock.calls.flat().join("\n")).toContain("cannot be combined with other options");
});

it("accepts adaptations only when the local interface asks for it", async () => {
  process.argv = ["node", "tool", "book.epub", "--strict"];
  expect((await parseArguments()).acceptAdaptations).toBeUndefined();
  process.argv = ["node", "tool", "book.epub", "--strict", "--accept-adaptations"];
  expect(await parseArguments()).toMatchObject({ strict: true, acceptAdaptations: true });
});

it("accepts a target size in megabytes for optimization only", async () => {
  process.argv = ["node", "tool", "book.epub", "--target-size", "25"];
  expect((await parseArguments()).targetSize).toBe(25);
  process.argv = ["node", "tool", "book.epub"];
  expect((await parseArguments()).targetSize).toBeUndefined();
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(process, "exit").mockImplementation(() => {
    throw new Error("exit");
  });
  for (const [flags, message] of [
    [["--target-size", "0"], "positive number"],
    [["--target-size", "abc"], "positive number"],
    [["--target-size", "5", "--preset", "lossless"], "lossless"],
    [["--target-size", "5", "--doctor"], "optimization only"],
    [["--target-size", "5", "--validate-only"], "--target-size"],
  ] as const) {
    error.mockClear();
    process.argv = ["node", "tool", "book.epub", ...flags];
    await expect(parseArguments()).rejects.toThrow();
    expect(error.mock.calls.flat().join("\n")).toContain(message);
  }
});

describe("--validate-only", () => {
  it.each([
    [["--validate-only", "book.epub"]],
    [["--validate-only", "-i", "book.epub", "--strict", "--validation-timeout", "5000"]],
    [["--validate-only", "book.epub", "--report-json=r.json", "--no-overwrite", "--profile"]],
  ])("accepts validation options %j", async (flags) => {
    process.argv = ["node", "tool", ...flags];
    const args = await parseArguments();
    expect(args.validateOnly).toBe(true);
    expect(args.input).toBe("book.epub");
  });

  it.each([
    [["-o", "out.epub"], "--output"],
    [["--preset", "author"], "--preset"],
    [["--convert-webp"], "--convert-webp"],
    [["--grayscale"], "--grayscale"],
    [["--no-convert-png"], "--convert-png"],
    [["--temp=work"], "--temp"],
    [["--doctor"], "--doctor"],
    [["--report-html", "r.html"], "--report-html"],
    [["--preserveCover"], "--preserve-cover"],
  ])("refuses %j, which would be ignored", async (flags, name) => {
    vi.spyOn(process, "exit").mockImplementation(() => {
      throw new Error("Rejected incompatible flags");
    });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    process.argv = ["node", "tool", "--validate-only", "book.epub", ...flags];
    await expect(parseArguments()).rejects.toThrow("Rejected incompatible flags");
    expect(error.mock.calls.flat().join("\n")).toContain(`cannot be combined with ${name}`);
  });

  it("refuses optimization settings from a configuration file and accepts validation ones", async () => {
    const fs = await import("fs-extra");
    const os = await import("node:os");
    const directory = await fs.default.mkdtemp(path.join(os.default.tmpdir(), "validate-only-"));
    try {
      const config = path.join(directory, "config.json");
      await fs.default.writeJson(config, { strict: true, "validate-only": true });
      process.argv = ["node", "tool", "--config", config, "book.epub"];
      expect(await parseArguments()).toMatchObject({ validateOnly: true, strict: true });

      await fs.default.writeJson(config, { "max-image-dim": 800 });
      vi.spyOn(process, "exit").mockImplementation(() => {
        throw new Error("Rejected incompatible flags");
      });
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      process.argv = ["node", "tool", "--config", config, "--validate-only", "book.epub"];
      await expect(parseArguments()).rejects.toThrow("Rejected incompatible flags");
      expect(error.mock.calls.flat().join("\n")).toContain(
        "cannot be combined with --max-image-dim"
      );
    } finally {
      await fs.default.remove(directory);
    }
  });
});
