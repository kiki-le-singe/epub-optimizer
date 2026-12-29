import { afterEach, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { buffer } from "node:stream/consumers";
import yazl from "yazl";
import {
  readUiDiagnosis,
  readUiReport,
  readUiValidation,
  runUiWorker,
  summarizeImageQuality,
  summarizeTarget,
  summarizeWeight,
} from "./worker.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true });
});
async function fixture() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "epub-ui-worker-test-"));
  roots.push(dir);
  await fs.writeFile(path.join(dir, "optimized.epub"), "output");
  const report = {
    success: true,
    content: { integrity: { valid: true } },
    validation: { exitCode: 0, totals: { fatals: 0, errors: 0, warnings: 0 } },
    sizes: { inputBytes: 12, outputBytes: 6, reductionPercent: 50 },
  };
  await fs.writeFile(path.join(dir, "report.json"), JSON.stringify(report));
  await fs.writeFile(path.join(dir, "report.html"), "report");
  return { dir, report };
}
it("accepts only successful, validated output with consistent sizes", async () => {
  const { dir } = await fixture();
  expect((await readUiReport(dir, 0)).summary).toMatchObject({
    inputBytes: 12,
    outputBytes: 6,
    reductionPercent: 50,
  });
  expect((await readUiReport(dir, 1)).success).toBe(false);
});
it.each(["warnings", "fatals", "integrity", "size", "report", "symlink"])(
  "refuses %s even with exit code zero",
  async (mode) => {
    const { dir, report } = await fixture();
    if (mode === "warnings") report.validation.totals.warnings = 1;
    if (mode === "fatals") report.validation.totals.fatals = 1;
    if (mode === "integrity") report.content.integrity.valid = false;
    if (mode === "size") report.sizes.outputBytes = 99;
    await fs.writeFile(path.join(dir, "report.json"), JSON.stringify(report));
    if (mode === "report") await fs.writeFile(path.join(dir, "report.json"), "invalid");
    if (mode === "symlink") {
      await fs.unlink(path.join(dir, "optimized.epub"));
      await fs.symlink(path.join(dir, "report.json"), path.join(dir, "optimized.epub"));
    }
    expect((await readUiReport(dir, 0)).success).toBe(false);
  }
);
it("runs a separate worker, parses split progress lines and keeps CLI safety options", async () => {
  const { dir } = await fixture();
  const script = path.join(dir, "fixture.cjs");
  await fs.writeFile(
    script,
    `const fs=require('node:fs');fs.writeFileSync('args.json',JSON.stringify(process.argv.slice(2)));process.stdout.write('=== Optimize');setTimeout(()=>process.stdout.write(' images ===\\n'),10);`
  );
  const stage = vi.fn();
  const worker = runUiWorker({
    directory: dir,
    preset: "lossless",
    onStage: stage,
    pipelinePath: script,
  });
  expect((await worker.done).success).toBe(true);
  expect(stage).toHaveBeenCalledWith("Optimize images");
  expect(JSON.parse(await fs.readFile(path.join(dir, "args.json"), "utf8"))).toEqual(
    expect.arrayContaining(["--strict", "--accept-adaptations", "--clean", "lossless"])
  );
});
it("reports only known adaptations of a special book", async () => {
  const { dir, report } = await fixture();
  const adaptations = async (value: unknown) => {
    await fs.writeFile(
      path.join(dir, "report.json"),
      JSON.stringify({ ...report, adaptations: value })
    );
    const result = await readUiReport(dir, 0);
    expect(result.success).toBe(true);
    return result.summary?.adaptations;
  };
  expect(await adaptations(["fixed-layout", "<b>x</b>", "protected-fonts"])).toEqual([
    "protected-fonts",
    "fixed-layout",
  ]);
  expect(await adaptations(undefined)).toEqual([]);
  expect(await adaptations("fixed-layout")).toEqual([]);
});
it("terminates a stalled worker on timeout", async () => {
  const { dir } = await fixture();
  const script = path.join(dir, "fixture.cjs");
  await fs.writeFile(script, "setInterval(()=>{},1000)");
  const worker = runUiWorker({
    directory: dir,
    preset: "balanced",
    onStage: () => {},
    pipelinePath: script,
    timeoutMs: 100,
    killGraceMs: 20,
  });
  expect(await worker.done).toMatchObject({
    success: false,
    errorCode: "timeout",
  });
});
it("supports explicit cancellation without accepting an existing output", async () => {
  const { dir } = await fixture();
  const script = path.join(dir, "fixture.cjs");
  await fs.writeFile(script, "setInterval(()=>{},1000)");
  const worker = runUiWorker({
    directory: dir,
    preset: "balanced",
    onStage: () => {},
    pipelinePath: script,
    killGraceMs: 20,
  });
  await worker.stop();
  expect(await worker.done).toMatchObject({ success: false, errorCode: "cancelled" });
});

const doctorReport = {
  analysisComplete: true,
  input: "input.epub",
  archiveBytes: 5000,
  optimization: { blocked: false, blockers: [] },
  opf: { version: "<script>alert(1)</script>" },
  content: { contentDocuments: 3 },
  references: { missing: 2, missingTargets: ["OPS/<b>.xhtml -> x.png"] },
  images: {
    count: 4,
    archivePercent: 72.5,
    largeRasterImages: [{}, {}],
    opaquePngCandidates: [{}],
    damaged: [{ href: "<b>plan</b>.png", reason: "untrusted" }],
    unused: [{ href: "<b>old</b>.png" }, {}],
    byMediaType: { "image/webp": { count: 3, bytes: 10 }, "image/png": { count: 1, bytes: 5 } },
    largest: [{ href: "<img src=x onerror=alert(1)>" }],
  },
  risks: [
    { level: "warning", code: "missing-references", message: "<b>untrusted</b>" },
    { level: "warning", code: "damaged-images", message: "<b>plan</b>.png" },
    { level: "info", code: "image-heavy", message: "text" },
    { level: "info", code: "webp-images", message: "3 WebP image(s)" },
    { level: "info", code: "unused-images", message: "<b>old</b>.png" },
    { level: "info", code: "<script>", message: "unknown code" },
    { level: "info", code: "duplicate-image-basenames", message: "not shown" },
  ],
  accessibility: {
    language: { package: ["fr"], documents: 3, documentsWithoutLanguage: ["a", "b"] },
    images: { total: 4, withoutTextAlternative: 1, emptyAlt: 2 },
    metadata: { accessMode: ["textual"], accessibilityFeature: [], accessibilityHazard: [] },
    pageNavigation: { pageBreaks: 7 },
    issues: [
      { level: "warning", code: "a11y-images-without-text-alternative", message: "<i>x</i>" },
      { level: "info", code: "a11y-no-conformance-claim", message: "not shown" },
    ],
  },
};
it("reduces a doctor report to numbers and known codes, without book-derived text", async () => {
  const { dir } = await fixture();
  await fs.writeFile(path.join(dir, "report.json"), JSON.stringify(doctorReport));
  const result = await readUiDiagnosis(dir, 0);
  expect(result).toEqual({
    success: true,
    reports: { json: true, html: false },
    diagnosis: {
      blocked: false,
      codes: [
        "missing-references",
        "damaged-images",
        "image-heavy",
        "webp-images",
        "unused-images",
        "a11y-images-without-text-alternative",
      ],
      archiveBytes: 5000,
      documents: 3,
      missingReferences: 2,
      images: {
        count: 4,
        archivePercent: 72.5,
        large: 2,
        pngCandidates: 1,
        webp: 3,
        damaged: 1,
        unused: 2,
      },
      accessibility: {
        documents: 3,
        documentsWithoutLanguage: 2,
        images: 4,
        imagesWithoutTextAlternative: 1,
        emptyAlt: 2,
        missingMetadata: ["accessibilityFeature", "accessibilityHazard"],
        pageBreaks: 7,
      },
    },
  });
  expect(JSON.stringify(result)).not.toMatch(/[<>]/);
});
it("reports a blocked book and refuses failed, malformed or linked diagnoses", async () => {
  const { dir } = await fixture();
  const report = path.join(dir, "report.json");
  const blocked = {
    analysisComplete: false,
    archiveBytes: 900,
    optimization: { blocked: true },
    risks: [{ level: "error", code: "drm", message: "blocked" }],
  };
  await fs.writeFile(report, JSON.stringify(blocked));
  expect((await readUiDiagnosis(dir, 0)).diagnosis).toMatchObject({
    blocked: true,
    codes: ["drm"],
    documents: 0,
    images: { count: 0, archivePercent: null },
  });
  const failed = { success: false, errorCode: "analysisFailed" };
  expect(await readUiDiagnosis(dir, 1)).toMatchObject(failed);
  await fs.writeFile(report, JSON.stringify({ ...blocked, archiveBytes: -1 }));
  expect(await readUiDiagnosis(dir, 0)).toMatchObject(failed);
  await fs.writeFile(report, "invalid");
  expect(await readUiDiagnosis(dir, 0)).toMatchObject(failed);
  await fs.writeFile(path.join(dir, "real.json"), JSON.stringify(blocked));
  await fs.unlink(report);
  await fs.symlink(path.join(dir, "real.json"), report);
  expect(await readUiDiagnosis(dir, 0)).toMatchObject(failed);
});
it("runs the read-only doctor in inspect mode", async () => {
  const { dir } = await fixture();
  await fs.unlink(path.join(dir, "optimized.epub"));
  const script = path.join(dir, "fixture.cjs");
  await fs.writeFile(
    script,
    `const fs=require('node:fs');fs.writeFileSync('args.json',JSON.stringify(process.argv.slice(2)));fs.writeFileSync('report.json',${JSON.stringify(JSON.stringify(doctorReport))});`
  );
  const worker = runUiWorker({
    directory: dir,
    preset: "balanced",
    mode: "inspect",
    onStage: () => {},
    pipelinePath: script,
  });
  expect((await worker.done).diagnosis?.documents).toBe(3);
  expect(JSON.parse(await fs.readFile(path.join(dir, "args.json"), "utf8"))).toEqual([
    "--doctor",
    "-i",
    "input.epub",
    "--report-json",
    "report.json",
  ]);
});
it("summarizes image fidelity from valid guard records only", async () => {
  expect(
    summarizeImageQuality({
      minSsim: 0.85,
      images: [
        { path: "<b>.png", operation: "to-webp", ssim: 0.93, outcome: "accepted" },
        { path: "b.png", operation: "to-webp", ssim: 1, outcome: "fallback" },
        { path: "c.jpg", operation: "recompress", ssim: 0.9, outcome: "accepted", grayscale: true },
        {
          path: "d.jpg",
          operation: "recompress",
          ssim: 0.4,
          outcome: "kept-original",
          grayscale: true,
        },
        { path: "e.jpg", operation: "recompress", ssim: 7, outcome: "accepted" },
        { path: "f.jpg", operation: "recompress", ssim: 0.9, outcome: "<script>" },
        null,
      ],
    })
  ).toEqual({ checked: 4, lowestSsim: 0.9, toWebp: 2, grayscale: 1, fallback: 1, keptOriginal: 1 });
  expect(summarizeImageQuality({ images: [{ ssim: 0.5, outcome: "kept-original" }] })).toEqual({
    checked: 1,
    lowestSsim: null,
    toWebp: 0,
    grayscale: 0,
    fallback: 0,
    keptOriginal: 1,
  });
  for (const absent of [undefined, {}, { images: "all" }, { images: [] }])
    expect(summarizeImageQuality(absent)).toBeUndefined();

  const { dir, report } = await fixture();
  await fs.writeFile(
    path.join(dir, "report.json"),
    JSON.stringify({
      ...report,
      imageQuality: { images: [{ operation: "recompress", ssim: 0.95, outcome: "accepted" }] },
    })
  );
  expect((await readUiReport(dir, 0)).summary?.images).toEqual({
    checked: 1,
    lowestSsim: 0.95,
    toWebp: 0,
    grayscale: 0,
    fallback: 0,
    keptOriginal: 0,
  });
});
it("reads the weight of a book, with safe names and sizes that add up to the file", async () => {
  const long = "début-" + "x".repeat(200) + "-fin.png";
  const weight = {
    categories: [
      { category: "images", files: 2, compressedBytes: 700, bytes: 900 },
      { category: "other", files: 1, compressedBytes: 40, bytes: 80 },
      { category: "text", files: 1, compressedBytes: 200, bytes: 600 },
    ],
    overheadBytes: 60,
    largest: [
      { path: "OPS/images/<b>plan</b>\u202E.png", category: "images", compressedBytes: 500 },
      { path: "OPS/" + long, category: "images", compressedBytes: 200 },
      { path: "OPS/a.xhtml", category: "<script>", compressedBytes: 200 },
      { path: 12, category: "text", compressedBytes: 200 },
      { path: "OPS/b.xhtml", category: "text", compressedBytes: 200 },
      { path: "OPS/content.opf", category: "other", compressedBytes: 40 },
    ],
  };
  const summary = summarizeWeight(weight, 1000)!;
  expect(summary.categories).toEqual([
    { category: "images", bytes: 700 },
    { category: "text", bytes: 200 },
    { category: "other", bytes: 100 },
  ]);
  // Names carry no folder; the page renders them as text only.
  expect(summary.largest).toEqual([
    { name: "b>\uFFFD.png", category: "images", bytes: 500 },
    { name: expect.stringMatching(/^début-x+…x+-fin\.png$/), category: "images", bytes: 200 },
    { name: "b.xhtml", category: "text", bytes: 200 },
  ]);
  expect([...summary.largest[1]!.name]).toHaveLength(80);

  const { dir } = await fixture();
  await fs.writeFile(
    path.join(dir, "report.json"),
    JSON.stringify({ ...doctorReport, archiveBytes: 1000, weight })
  );
  expect((await readUiDiagnosis(dir, 0)).diagnosis?.weight).toEqual(summary);

  const images = weight.categories[0]!;
  for (const invalid of [
    undefined,
    null,
    {},
    { categories: [], largest: [] },
    { ...weight, largest: "all" },
    { ...weight, categories: [null] },
    { ...weight, categories: [images, images] },
    { ...weight, categories: [{ ...images, category: "toString" }] },
    { ...weight, categories: [{ ...images, compressedBytes: 1001 }] },
    { ...weight, categories: [{ ...images, compressedBytes: -1 }] },
  ])
    expect(summarizeWeight(invalid, 1000)).toBeUndefined();
});
it("summarizes the outcome of a requested maximum size", async () => {
  const attempts = [{ maxImageDim: 1600, outputBytes: 9 }];
  const usual = { bytes: 25_000_000, reached: true, maxImageDim: 1600, attempts };
  // The image limit is mentioned only when images had to be reduced further.
  expect(summarizeTarget(usual)).toEqual({ bytes: 25_000_000, reached: true });
  expect(summarizeTarget({ ...usual, reached: false, maxImageDim: 800 })).toEqual({
    bytes: 25_000_000,
    reached: false,
    imageLimit: 800,
  });
  // WebP is suggested only for a book above its maximum size.
  const suggested = { ...usual, webpSuggested: true };
  expect(summarizeTarget({ ...suggested, reached: false })?.webpSuggested).toBe(true);
  expect(summarizeTarget(suggested)).not.toHaveProperty("webpSuggested");
  for (const invalid of [undefined, {}, { bytes: "25", reached: true }, { bytes: 25 }])
    expect(summarizeTarget(invalid)).toBeUndefined();

  const { dir, report } = await fixture();
  await fs.writeFile(
    path.join(dir, "report.json"),
    JSON.stringify({ ...report, targetSize: usual })
  );
  expect((await readUiReport(dir, 0)).summary?.target).toEqual({
    bytes: 25_000_000,
    reached: true,
  });
});
it("passes WebP conversion to the optimizer only when asked, never to the doctor", async () => {
  const args = async (options: { webp?: boolean; mode?: "inspect" }) => {
    const { dir } = await fixture();
    const script = path.join(dir, "fixture.cjs");
    await fs.writeFile(
      script,
      "require('node:fs').writeFileSync('args.json',JSON.stringify(process.argv.slice(2)));"
    );
    await runUiWorker({
      directory: dir,
      preset: "balanced",
      onStage: () => {},
      pipelinePath: script,
      ...options,
    }).done;
    return JSON.parse(await fs.readFile(path.join(dir, "args.json"), "utf8")) as string[];
  };
  expect(await args({ webp: true })).toContain("--convert-webp");
  expect(await args({})).not.toContain("--convert-webp");
  expect(await args({ webp: true, mode: "inspect" })).not.toContain("--convert-webp");
  expect(await args({ grayscale: true })).toContain("--grayscale");
  expect(await args({ grayscale: true, mode: "validate" })).not.toContain("--grayscale");
});

it("makes the desktop application run the worker as Node.js, and nothing else", async () => {
  const mode = async () => {
    const { dir } = await fixture();
    const script = path.join(dir, "fixture.cjs");
    await fs.writeFile(
      script,
      "require('node:fs').writeFileSync('mode.txt',process.env.ELECTRON_RUN_AS_NODE??'none');"
    );
    await runUiWorker({
      directory: dir,
      preset: "balanced",
      onStage: () => {},
      pipelinePath: script,
    }).done;
    return fs.readFile(path.join(dir, "mode.txt"), "utf8");
  };
  expect(await mode()).toBe("none");
  const versions = Object.getOwnPropertyDescriptor(process, "versions")!;
  Object.defineProperty(process, "versions", {
    ...versions,
    value: { ...process.versions, electron: "45.8.2" },
  });
  try {
    expect(await mode()).toBe("1");
  } finally {
    Object.defineProperty(process, "versions", versions);
  }
});

it("passes the cover and PNG options to the optimizer only when asked", async () => {
  const args = async (options: {
    cover?: boolean;
    png?: boolean;
    imageSize?: 0 | 1200;
    targetSize?: 25;
    mode?: "inspect" | "validate";
  }) => {
    const { dir } = await fixture();
    const script = path.join(dir, "fixture.cjs");
    await fs.writeFile(
      script,
      "require('node:fs').writeFileSync('args.json',JSON.stringify(process.argv.slice(2)));"
    );
    await runUiWorker({
      directory: dir,
      preset: "balanced",
      onStage: () => {},
      pipelinePath: script,
      ...options,
    }).done;
    return JSON.parse(await fs.readFile(path.join(dir, "args.json"), "utf8")) as string[];
  };
  expect(await args({ cover: true })).toContain("--preserve-cover");
  expect(await args({})).not.toContain("--preserve-cover");
  expect(await args({ png: true })).toContain("--recompress-png");
  expect(await args({})).not.toContain("--recompress-png");
  expect(await args({ png: true, mode: "inspect" })).not.toContain("--recompress-png");
  for (const imageSize of [0, 1200] as const) {
    const passed = await args({ imageSize });
    expect(passed[passed.indexOf("--max-image-dim") + 1]).toBe(String(imageSize));
  }
  expect(await args({})).not.toContain("--max-image-dim");
  expect(await args({ imageSize: 1200, mode: "inspect" })).not.toContain("--max-image-dim");
  const limited = await args({ targetSize: 25 });
  expect(limited[limited.indexOf("--target-size") + 1]).toBe("25");
  expect(await args({})).not.toContain("--target-size");
  expect(await args({ targetSize: 25, mode: "inspect" })).not.toContain("--target-size");
  expect(await args({ cover: true, mode: "inspect" })).not.toContain("--preserve-cover");
  expect(await args({ cover: true, mode: "validate" })).toEqual([
    "--validate-only",
    "-i",
    "input.epub",
    "--report-json",
    "report.json",
  ]);
});

it("applies the advanced settings, and writes the author configuration beside the book", async () => {
  const { dir } = await fixture();
  const script = path.join(dir, "args.cjs");
  await fs.writeFile(
    script,
    `require('node:fs').writeFileSync('args.json',JSON.stringify(process.argv.slice(2)));`
  );
  const run = async (options: Partial<Parameters<typeof runUiWorker>[0]>) => {
    const worker = runUiWorker({
      directory: dir,
      preset: "author",
      onStage: vi.fn(),
      pipelinePath: script,
      ...options,
    });
    await worker.done;
    return JSON.parse(await fs.readFile(path.join(dir, "args.json"), "utf8")) as string[];
  };
  const after = (args: string[], flag: string) => args[args.indexOf(flag) + 1];
  const plain = await run({});
  expect(plain).toContain("--strict");
  expect(after(plain, "--image-concurrency")).toBe("1");
  expect(plain).not.toContain("--validation-timeout");
  const onProcess = vi.fn();
  expect(after(await run({ imageConcurrency: 3, onProcess }), "--image-concurrency")).toBe("3");
  expect(onProcess).toHaveBeenCalledOnce();

  const authorConfig = '{"summaryHref":"sommaire.xhtml"}';
  const chosen = { concurrency: 4, minutes: 60, warnings: true, authorConfig };
  const args = await run(chosen);
  expect(args).not.toContain("--strict");
  expect(args.filter((arg) => arg === "--image-concurrency")).toHaveLength(1);
  expect(after(args, "--image-concurrency")).toBe("4");
  expect(after(args, "--validation-timeout")).toBe("3600000");
  expect(await fs.readFile(path.join(dir, after(args, "--author-config")!), "utf8")).toBe(
    authorConfig
  );
  // An EPUBCheck check only follows the time limit.
  const check = await run({ ...chosen, mode: "validate" });
  expect(after(check, "--validation-timeout")).toBe("3600000");
  expect(check).not.toContain("--author-config");
  expect(check).not.toContain("--image-concurrency");
});
it("accepts EPUBCheck warnings on request only, and never errors", async () => {
  const { dir, report } = await fixture();
  const read = async (totals: object) => {
    const validation = { ...report.validation, totals: { ...report.validation.totals, ...totals } };
    await fs.writeFile(path.join(dir, "report.json"), JSON.stringify({ ...report, validation }));
    return readUiReport(dir, 0, true);
  };
  const accepted = await read({ warnings: 2 });
  expect(accepted.success).toBe(true);
  expect(accepted.summary?.warnings).toBe(2);
  expect((await readUiReport(dir, 0)).success).toBe(false);
  for (const totals of [{ errors: 1 }, { fatals: 1 }, { warnings: -1 }, { warnings: "2" }])
    expect((await read(totals)).success).toBe(false);
});
it("reduces a validation-only report to EPUBCheck totals and the checked size", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "epub-ui-worker-test-"));
  roots.push(dir);
  await fs.writeFile(path.join(dir, "input.epub"), "1234567890");
  const write = (report: unknown) =>
    fs.writeFile(path.join(dir, "report.json"), JSON.stringify(report));
  const report = (totals: object, success: boolean) => ({
    mode: "validate-only",
    success,
    validation: { totals, messages: [{ message: "<p>book text</p>" }] },
  });

  await write(report({ fatals: 0, errors: 0, warnings: 2, infos: 0 }, true));
  expect(await readUiValidation(dir, 0)).toEqual({
    success: true,
    validation: { fatals: 0, errors: 0, warnings: 2, bytes: 10 },
    reports: { json: true, html: false },
  });

  await write(report({ fatals: 0, errors: 3, warnings: 0, infos: 0 }, false));
  expect(await readUiValidation(dir, 1)).toEqual({
    success: false,
    validation: { fatals: 0, errors: 3, warnings: 0, bytes: 10 },
    reports: { json: true, html: false },
  });

  // An optimization report, missing totals or a missing report are not a validation result.
  for (const value of [
    { ...report({ fatals: 0, errors: 0, warnings: 0 }, true), mode: undefined },
    report({ fatals: 0, errors: "x", warnings: 0 }, true),
  ]) {
    await write(value);
    expect(await readUiValidation(dir, 0)).toMatchObject({
      success: false,
      errorCode: "validationFailed",
    });
  }
  await fs.unlink(path.join(dir, "report.json"));
  expect(await readUiValidation(dir, 0)).toEqual({
    success: false,
    errorCode: "validationFailed",
    reports: { json: false, html: false },
  });
});

it("adds image comparisons to a validated result, and never fails it for them", async () => {
  const { dir, report } = await fixture();
  const zip = async (file: string, name: string, content: Buffer) => {
    const archive = new yazl.ZipFile();
    archive.addBuffer(content, name);
    archive.end();
    await fs.writeFile(path.join(dir, file), await buffer(archive.outputStream));
  };
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
  await zip("input.epub", "OPS/a.jpg", Buffer.concat([jpeg, Buffer.alloc(40)]));
  await zip("optimized.epub", "OPS/a.jpg", jpeg);
  const outputBytes = (await fs.stat(path.join(dir, "optimized.epub"))).size;
  const records = [{ path: "OPS/a.jpg", operation: "recompress", ssim: 0.96, outcome: "accepted" }];
  await fs.writeFile(
    path.join(dir, "report.json"),
    JSON.stringify({
      ...report,
      sizes: { ...report.sizes, outputBytes },
      imageQuality: { minSsim: 0.9, images: records },
    })
  );
  const result = await readUiReport(dir, 0);
  expect(result.success).toBe(true);
  expect(result.comparisons).toEqual([
    {
      before: "OPS/a.jpg",
      after: "OPS/a.jpg",
      ssim: 0.96,
      operations: ["recompress"],
      fallback: false,
      beforeBytes: 48,
      afterBytes: 8,
    },
  ]);

  await fs.writeFile(path.join(dir, "input.epub"), "not a zip");
  expect(await readUiReport(dir, 0)).toMatchObject({ success: true, comparisons: [] });
});
