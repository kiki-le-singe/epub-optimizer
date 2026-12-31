import fs from "node:fs";
import vm from "node:vm";
import { describe, expect, it, vi } from "vitest";
import { requireChecks, type Job } from "../../scripts/require-checks.js";

const needs = (changed: Record<string, string> = {}) =>
  Object.fromEntries(
    Object.entries({
      ...{ audit: "success", quality: "success", docker: "success", desktop: "success" },
      ...changed,
    }).map(([name, result]) => [name, { result }])
  );
/** What GitHub records when no Mac took the job. */
const abandoned: Job = {
  id: 7,
  name: "desktop / macOS arm64",
  conclusion: "cancelled",
  runner_id: 0,
};
const reason = "The job was not acquired by Runner of type hosted even after multiple attempts";
const others: Job[] = [
  { id: 1, name: "audit / audit", conclusion: "success", runner_id: 11 },
  { id: 2, name: "docker / Docker arm64", conclusion: "success", runner_id: 12 },
];
const github = (jobs: Job[], messages: Array<string | null> = [reason]) => ({
  jobs: vi.fn(() => [...others, ...jobs]),
  annotations: vi.fn(() => messages.map((message) => ({ message }))),
  pause: vi.fn(async () => {}),
});

describe("required checks", () => {
  it("passes without asking GitHub when every check succeeded", async () => {
    const services = github([]);
    await expect(requireChecks(needs(), true, services)).resolves.toBe("passed");
    expect(services.jobs).not.toHaveBeenCalled();
  });

  it.each(["cancelled", "failure"])(
    "does not block a merge when no Mac was free, reported as %s",
    async (desktop) => {
      const services = github([abandoned]);
      await expect(requireChecks(needs({ desktop }), true, services)).resolves.toBe("no free Mac");
      expect(services.annotations).toHaveBeenCalledWith(7);
    }
  );

  it("waits for the explanation of GitHub, which can be late", async () => {
    const services = github([abandoned]);
    services.jobs.mockReturnValueOnce([...others, { ...abandoned, conclusion: null }]);
    services.annotations.mockReturnValueOnce([]);
    await expect(requireChecks(needs({ desktop: "cancelled" }), true, services)).resolves.toBe(
      "no free Mac"
    );
    expect(services.pause).toHaveBeenCalledTimes(2);
  });

  it.each<[string, string, Job[], string[]]>([
    ["failed", "failure", [{ ...abandoned, conclusion: "failure", runner_id: 9 }], [reason]],
    ["stopped after it started", "cancelled", [{ ...abandoned, runner_id: 9 }], [reason]],
    ["was cancelled by someone", "cancelled", [abandoned], ["The run was canceled by @someone."]],
    ["was skipped", "skipped", [{ ...abandoned, name: "desktop" }], [reason]],
    ["is ambiguous", "cancelled", [abandoned, abandoned], [reason]],
  ])("blocks a merge when the macOS job %s", async (_name, desktop, jobs, messages) => {
    await expect(requireChecks(needs({ desktop }), true, github(jobs, messages))).rejects.toThrow(
      `desktop=${desktop}`
    );
  });

  it("accepts a macOS job skipped where the workflow does not need it", async () => {
    const services = github([]);
    await expect(requireChecks(needs({ desktop: "skipped" }), false, services)).resolves.toBe(
      "not needed"
    );
    expect(services.jobs).not.toHaveBeenCalled();
  });

  it("still blocks a macOS job that failed or is missing where it is not needed", async () => {
    const failed = { ...abandoned, conclusion: "failure", runner_id: 9 };
    await expect(
      requireChecks(needs({ desktop: "failure" }), false, github([failed]))
    ).rejects.toThrow("desktop=failure");
    const incomplete = needs();
    delete incomplete.desktop;
    await expect(requireChecks(incomplete, false, github([]))).rejects.toThrow("desktop=missing");
  });

  it.each(["audit", "quality", "docker"])(
    "still blocks a merge when %s did not succeed",
    async (name) => {
      for (const result of ["failure", "cancelled", "skipped"]) {
        const services = github([abandoned]);
        await expect(
          requireChecks(needs({ [name]: result, desktop: "cancelled" }), true, services)
        ).rejects.toThrow(`${name}=${result}`);
        await expect(
          requireChecks(needs({ [name]: result, desktop: "skipped" }), false, services)
        ).rejects.toThrow(`${name}=${result}`);
        expect(services.jobs).not.toHaveBeenCalled();
      }
    }
  );

  it("blocks a merge when a check is missing or GitHub does not answer", async () => {
    await expect(requireChecks({ audit: { result: "success" } }, true, github([]))).rejects.toThrow(
      "docker=missing"
    );
    const services = github([abandoned]);
    services.jobs.mockImplementation(() => {
      throw new Error("HTTP 503");
    });
    await expect(requireChecks(needs({ desktop: "cancelled" }), true, services)).rejects.toThrow(
      "503"
    );
  });
});

describe("where the CI workflow tests the macOS application", () => {
  const workflow = fs.readFileSync(".github/workflows/ci.yml", "utf8");
  const condition = /if: &mac-needed >-\s+\$\{\{([^}]+)\}\}/.exec(workflow)![1]!;
  const repository = "kiki-le-singe/epub-optimizer";
  const pullRequest = (base: string, head: string, from = repository) => ({
    event_name: "pull_request",
    base_ref: base,
    head_ref: head,
    event: { pull_request: { head: { repo: { full_name: from } } } },
  });
  const other = (event_name: string) => ({
    ...{ event_name, base_ref: "", head_ref: "" },
    event: {},
  });

  // The operators and strings of this expression mean the same in JavaScript.
  it.each([
    ["a change for develop", pullRequest("develop", "codex/feature"), true],
    ["a manual run", other("workflow_dispatch"), true],
    ["a push to develop or main", other("push"), false],
    ["a release PR", pullRequest("main", "codex/release-3.35.0"), false],
    ["the synchronization", pullRequest("develop", "codex/sync-main-develop"), false],
    [
      "a fork that takes the name of the synchronization",
      pullRequest("develop", "codex/sync-main-develop", "someone/epub-optimizer"),
      true,
    ],
  ])("decides for %s", (_name, github, needed) => {
    expect(vm.runInNewContext(condition, { github: { ...github, repository } })).toBe(needed);
  });
});
