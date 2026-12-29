import { describe, expect, it } from "vitest";
import type { JobView } from "../src/ui/job-view.js";
import { SavedResults } from "./results.js";

const ID = "11111111-2222-4333-8444-555555555555";
const OTHER = "99999999-2222-4333-8444-555555555555";
const base = "http://127.0.0.1:48787/api/jobs";
const job = (changes: Partial<JobView> = {}) =>
  ({
    id: ID,
    name: "book.epub",
    preset: "balanced",
    mode: "optimize",
    state: "success",
    stage: "Complete",
    summary: { outputBytes: 100 },
    ...changes,
  }) as JobView;

describe("results lost when the window closes", () => {
  it("counts a book in progress and an optimized book that was not saved", () => {
    const results = new SavedResults();
    expect(results.wouldLose([])).toBe(false);
    expect(results.wouldLose([job()])).toBe(true);
    for (const state of ["uploading", "running", "cancelling"] as const)
      expect(results.wouldLose([job({ state, summary: undefined })])).toBe(true);
  });
  it("ignores failed books, analyses and checks, which have nothing to save", () => {
    const results = new SavedResults();
    for (const changes of [
      { state: "failed" },
      { state: "cancelled" },
      { mode: "inspect" },
      { mode: "validate" },
    ] as const)
      expect(results.wouldLose([job({ ...changes, summary: undefined })])).toBe(false);
  });
  it("remembers saved books one by one or all together", () => {
    const books = [job(), job({ id: OTHER })];
    const results = new SavedResults();
    results.remember(`${base}/${ID}/download`, books);
    expect(results.wouldLose([books[0]!])).toBe(false);
    expect(results.wouldLose(books)).toBe(true);
    results.remember(`${base}/download`, books);
    expect(results.wouldLose(books)).toBe(false);
  });
  it("does not take a report for the book", () => {
    const results = new SavedResults();
    results.remember(`${base}/${ID}/html`, [job()]);
    expect(results.wouldLose([job()])).toBe(true);
  });
  it("asks again when WebP gave a saved book a lighter version", () => {
    const results = new SavedResults();
    results.remember(`${base}/${ID}/download`, [job()]);
    const lighter = job({ summary: { outputBytes: 60 } as JobView["summary"] });
    expect(results.wouldLose([lighter])).toBe(true);
  });
});
