import { afterEach, describe, expect, it, vi } from "vitest";
import fs from "fs-extra";
import os from "node:os";
import path from "node:path";
import {
  assertDistinctInputOutput,
  assertSafeOutputTarget,
  assertSafeReportPath,
  commitCandidateOutput,
  createCandidateOutputPath,
  watchInterruptedOutputs,
} from "./output-transaction.js";

const root = path.join(os.tmpdir(), "epub-optimizer-output-transaction-test");

afterEach(async () => {
  await fs.remove(root);
});

describe("output transaction", () => {
  it.each(["ENOTSUP", "EOPNOTSUPP"])(
    "explains unsupported hard links (%s) without replacing a competing file",
    async (code) => {
      const output = path.join(root, "existing.epub");
      const candidate = await createCandidateOutputPath(output);
      await fs.writeFile(output, "other writer");
      await fs.writeFile(candidate, "validated");
      const link = vi
        .spyOn(fs, "link")
        .mockRejectedValueOnce(Object.assign(new Error(code), { code }));
      try {
        await expect(commitCandidateOutput(candidate, output, false)).rejects.toThrow(
          /--no-overwrite.*hard links.*exFAT.*destination/i
        );
        expect(await fs.readFile(output, "utf8")).toBe("other writer");
        expect(await fs.readFile(candidate, "utf8")).toBe("validated");
      } finally {
        link.mockRestore();
      }
    }
  );
  it("refuses identical input and output paths", () => {
    expect(() => assertDistinctInputOutput("book.epub", "./book.epub")).toThrow(
      "Input and output paths must be different"
    );
  });

  it("refuses a JSON report that would overwrite the input or output", () => {
    expect(() => assertSafeReportPath("book.epub", "./book.epub", "out.epub")).toThrow(
      "JSON report path must be different"
    );
    expect(() => assertSafeReportPath("out.epub", "book.epub", "./out.epub")).toThrow(
      "JSON report path must be different"
    );
  });

  it("detects hard links that point at the same file", async () => {
    const input = path.join(root, "input.epub");
    const output = path.join(root, "output.epub");
    await fs.ensureDir(root);
    await fs.writeFile(input, "original");
    await fs.link(input, output);

    expect(() => assertDistinctInputOutput(input, output)).toThrow(
      "Input and output paths must be different"
    );
    expect(() => assertSafeReportPath(output, input, "other.epub")).toThrow(
      "JSON report path must be different"
    );
  });

  it("detects missing targets that alias through a symbolic-link parent", async () => {
    const realDir = path.join(root, "real");
    const aliasDir = path.join(root, "alias");
    const output = path.join(realDir, "output.epub");
    const report = path.join(aliasDir, "output.epub");
    await fs.ensureDir(realDir);
    await fs.symlink(realDir, aliasDir, "dir");

    expect(() => assertSafeReportPath(report, "input.epub", output)).toThrow(
      "JSON report path must be different"
    );
  });

  it.runIf(process.platform === "darwin" || process.platform === "win32")(
    "detects case-only aliases on case-insensitive platforms",
    () => {
      expect(() =>
        assertSafeReportPath(
          path.join(root, "OUTPUT.epub"),
          "input.epub",
          path.join(root, "output.epub")
        )
      ).toThrow("JSON report path must be different");
    }
  );

  it("refuses to replace a directory or symbolic link as the output target", async () => {
    const directory = path.join(root, "directory.epub");
    const target = path.join(root, "target.epub");
    const symlink = path.join(root, "symlink.epub");
    const brokenSymlink = path.join(root, "broken-symlink.epub");
    await fs.ensureDir(directory);
    await fs.writeFile(target, "existing");
    await fs.symlink(target, symlink);
    await fs.symlink(path.join(root, "missing.epub"), brokenSymlink);

    await expect(assertSafeOutputTarget(directory)).rejects.toThrow("refusing unsafe target");
    await expect(assertSafeOutputTarget(symlink)).rejects.toThrow("refusing unsafe target");
    await expect(assertSafeOutputTarget(brokenSymlink)).rejects.toThrow("refusing unsafe target");
    await expect(assertSafeOutputTarget(target)).resolves.toBeUndefined();
  });

  it("refuses a JSON report path that is not a regular file", async () => {
    const directory = path.join(root, "report.json");
    await fs.ensureDir(directory);
    expect(() => assertSafeReportPath(directory, "input.epub", "output.epub")).toThrow(
      "JSON report path must be a regular file"
    );
  });

  it("publishes exactly one of two concurrent validated candidates without replacing the winner", async () => {
    const output = path.join(root, "shared.epub");
    const candidates = await Promise.all([
      createCandidateOutputPath(output),
      createCandidateOutputPath(output),
    ]);
    await Promise.all(candidates.map((file, i) => fs.writeFile(file, String(i))));
    const results = await Promise.allSettled(
      candidates.map((file) => commitCandidateOutput(file, output, false))
    );
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(await fs.readFile(output, "utf8")).toBe(
      String(results.findIndex((result) => result.status === "fulfilled"))
    );
  });

  it("cleans what a killed run left, and nothing else", async () => {
    const [first, second, third] = ["a.epub", "b.epub", "c.epub"].map((name) =>
      path.join(root, name)
    ) as [string, string, string];
    const id = "00000000-0000-4000-8000-00000000000";
    const file = (name: string) => path.join(root, name);
    const earlier = `.a.candidate-${id}1.epub`;
    await fs.outputFile(file(earlier), "another run");
    await fs.writeFile(file("notes.txt"), "notes");
    const clean = await watchInterruptedOutputs([first, second, third]);
    // Killed between the two renames of a replacement: only the backup holds the old book.
    await fs.writeFile(file(`.a.backup-${id}2.epub`), "old a");
    await fs.writeFile(file(`.a.candidate-${id}3.epub`), "unfinished");
    // Killed just after them: the new book is complete.
    await fs.writeFile(second, "new b");
    await fs.writeFile(file(`.b.backup-${id}4.epub`), "old b");
    await fs.writeFile(file(`.other.candidate-${id}5.epub`), "not planned");
    await clean();
    expect(
      Object.fromEntries(
        await Promise.all(
          (await fs.readdir(root)).map(async (name) => [
            name,
            await fs.readFile(file(name), "utf8"),
          ])
        )
      )
    ).toEqual({
      [earlier]: "another run",
      [`.other.candidate-${id}5.epub`]: "not planned",
      "a.epub": "old a",
      "b.epub": "new b",
      "notes.txt": "notes",
    });
    // A folder that was never created holds nothing to clean.
    await (
      await watchInterruptedOutputs([path.join(root, "missing", "a.epub")])
    )();
  });

  it("publishes a candidate only when explicitly committed", async () => {
    const output = path.join(root, "output.epub");
    await fs.ensureDir(root);
    await fs.writeFile(output, "previous");
    const candidate = await createCandidateOutputPath(output);
    await fs.writeFile(candidate, "validated");

    expect(await fs.readFile(output, "utf8")).toBe("previous");
    await commitCandidateOutput(candidate, output);
    expect(await fs.readFile(output, "utf8")).toBe("validated");
  });
});
