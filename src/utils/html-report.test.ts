import { afterEach, describe, expect, it } from "vitest";
import fs from "fs-extra";
import os from "node:os";
import path from "node:path";
import {
  compareResources,
  renderHtmlReport,
  snapshotResources,
  writeHtmlReport,
} from "./html-report.js";
import { createPipelineReport } from "./run-report.js";
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => fs.remove(dir)));
});
describe("HTML optimization reports", () => {
  it("escapes untrusted filenames, paths and diagnostics without active embedded content", () => {
    const payload = '<script>alert("x")</script><img src="https://example.invalid/a">';
    const report = createPipelineReport({
      input: payload,
      output: payload,
      preset: "balanced",
      strict: false,
    });
    report.error = payload;
    report.steps.push({ name: payload, status: "failed", durationMs: 5, messages: [payload] });
    report.resources = [{ path: payload, status: "modified", beforeBytes: 100, afterBytes: 50 }];
    const html = renderHtmlReport(report);
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<img ");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("default-src 'none'");
    expect(html).toContain("not run");
    expect(html).toContain("not completed");
  });
  it.each([
    [-12.5, "12.5% increase"],
    [12.5, "12.5% reduction"],
    [0, "Unchanged"],
    [-0.001, "Less than 0.1% increase"],
  ])("describes size changes for %s without mutating report data", (reductionPercent, label) => {
    const report = createPipelineReport({
      input: "book.epub",
      output: "out.epub",
      preset: "balanced",
      strict: false,
    });
    const savedBytes = reductionPercent * 1000;
    report.sizes = {
      inputBytes: 100000,
      outputBytes: 100000 - savedBytes,
      savedBytes,
      reductionPercent,
    };
    const json = JSON.stringify(report);
    expect(renderHtmlReport(report)).toContain(`Size change<strong>${label}</strong>`);
    expect(JSON.stringify(report)).toBe(json);
  });
  it("omits empty SSIM categories rather than inventing a minimum", () => {
    const report = createPipelineReport({
      input: "book.epub",
      output: "out.epub",
      preset: "balanced",
      strict: false,
    });
    report.imageQuality = {
      minSsim: 0.85,
      images: [{ path: "a.png", operation: "recompress", ssim: 0.72, outcome: "kept-original" }],
    };
    expect(renderHtmlReport(report)).not.toContain("Lowest SSIM for retained");
    expect(renderHtmlReport(report)).toContain("Lowest SSIM for rejected encodes: 0.720");
    report.imageQuality.images = [];
    expect(renderHtmlReport(report)).not.toContain("Lowest SSIM");
  });
  it("lists escaped image quality scores and their outcomes", () => {
    const report = createPipelineReport({
      input: "book.epub",
      output: "out.epub",
      preset: "balanced",
      strict: false,
    });
    report.imageQuality = {
      minSsim: 0.85,
      images: [
        {
          path: "OPS/<b>.png",
          operation: "png-to-jpeg",
          convertedTo: "OPS/<b>.jpg",
          ssim: 0.91234,
          outcome: "accepted",
        },
        { path: "OPS/art.png", operation: "recompress", ssim: 0.8, outcome: "kept-original" },
      ],
    };
    const html = renderHtmlReport(report);
    expect(html).toContain("<h2>Image quality</h2>");
    expect(html).toContain("SSIM 0.85");
    expect(html).toContain("Lowest SSIM for retained encodes: 0.912");
    expect(html).toContain("Lowest SSIM for rejected encodes: 0.800");
    report.imageQuality.images.push({
      path: "retry.jpg",
      operation: "recompress",
      ssim: 0.87,
      outcome: "fallback",
    });
    expect(renderHtmlReport(report)).toContain("Lowest SSIM for retained encodes: 0.870");
    expect(html).toContain("OPS/&lt;b&gt;.png<br>→ OPS/&lt;b&gt;.jpg");
    expect(html).toContain("<td>0.912</td><td>kept configured encode</td>");
    expect(html).toContain("<td>0.800</td><td>original kept</td>");
    expect(html).toContain("intended resizing is not counted");
    report.imageQuality.images[0]!.grayscale = true;
    expect(renderHtmlReport(report)).toContain(
      "intended resizing and the requested loss of colors are not counted"
    );
    delete report.imageQuality;
    expect(renderHtmlReport(report)).not.toContain("Image quality");
  });

  it("distinguishes a validated published output from later cleanup failure", () => {
    const report = createPipelineReport({
      input: "book.epub",
      output: "out.epub",
      preset: "lossless",
      strict: true,
    });
    report.steps = [
      { name: "Validate candidate EPUB", status: "success", durationMs: 100, messages: [] },
      { name: "Publish validated EPUB", status: "success", durationMs: 5, messages: [] },
    ];
    const html = renderHtmlReport(report);
    expect(html).toContain("Failed");
    expect(html).toContain("Output publication: <strong>completed</strong>");
    expect(html).toContain("EPUBCheck: <strong>success</strong>");
  });
  it("escapes detailed EPUBCheck messages, contexts, suggestions and locations", () => {
    const payload = '<script>alert("diagnostic")</script>';
    const report = createPipelineReport({
      input: "book.epub",
      output: "out.epub",
      preset: "balanced",
      strict: false,
    });
    report.validation = {
      source: "json",
      checkerVersion: "5.4.0",
      exitCode: 1,
      totals: { fatals: 0, errors: 1, warnings: 0, infos: 0 },
      messages: [
        {
          code: "RSC-005",
          severity: "ERROR",
          message: payload,
          locations: [{ path: payload, line: 12, column: 3, context: payload }],
          additionalLocations: 7,
          suggestion: payload,
        },
      ],
    };
    const html = renderHtmlReport(report);
    expect(html).toContain("EPUBCheck diagnostics");
    expect(html).toContain("RSC-005");
    expect(html).toContain("Errors: 1");
    expect(html).toContain(":12:3");
    expect(html).toContain("7 additional locations");
    expect(html).not.toContain("<script>");
    expect(html.match(/&lt;script&gt;/g)).toHaveLength(4);
    report.validation = {
      source: "unavailable",
      exitCode: null,
      messages: [],
      diagnosticsError: payload,
    };
    const unavailable = renderHtmlReport(report);
    expect(unavailable).toContain("Message totals unavailable");
    expect(unavailable).toContain("No detailed messages returned");
    expect(unavailable).not.toContain("<script>");
  });
  it("compares resource bytes and content while excluding ownership markers and symlinks", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "epub-html-"));
    dirs.push(dir);
    await fs.writeFile(path.join(dir, "same.txt"), "same");
    await fs.writeFile(path.join(dir, "changed.txt"), "before");
    await fs.writeFile(path.join(dir, "removed.png"), "png");
    await fs.symlink(path.join(dir, "same.txt"), path.join(dir, "link"));
    const before = await snapshotResources(dir);
    await fs.writeFile(path.join(dir, "changed.txt"), "after!");
    await fs.remove(path.join(dir, "removed.png"));
    await fs.writeFile(path.join(dir, "added.jpg"), "jpeg");
    const changes = compareResources(before, await snapshotResources(dir));
    expect(changes.map((item) => [item.path, item.status])).toEqual([
      ["added.jpg", "added"],
      ["changed.txt", "modified"],
      ["removed.png", "removed"],
      ["same.txt", "unchanged"],
    ]);
    const report = createPipelineReport({
      input: "book.epub",
      output: "out.epub",
      preset: "balanced",
      strict: false,
    });
    report.resources = changes;
    const target = path.join(dir, "reports", "report.html");
    await writeHtmlReport(report, target);
    expect(await fs.readFile(target, "utf8")).toContain("1 modified");
  });
});
