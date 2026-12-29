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
    await expect(requireChecks(needs(), services)).resolves.toEqual({ macTested: true });
    expect(services.jobs).not.toHaveBeenCalled();
  });

  it.each(["cancelled", "failure"])(
    "does not block a merge when no Mac was free, reported as %s",
    async (desktop) => {
      const services = github([abandoned]);
      await expect(requireChecks(needs({ desktop }), services)).resolves.toEqual({
        macTested: false,
      });
      expect(services.annotations).toHaveBeenCalledWith(7);
    }
  );

  it("waits for the explanation of GitHub, which can be late", async () => {
    const services = github([abandoned]);
    services.jobs.mockReturnValueOnce([...others, { ...abandoned, conclusion: null }]);
    services.annotations.mockReturnValueOnce([]);
    await expect(requireChecks(needs({ desktop: "cancelled" }), services)).resolves.toEqual({
      macTested: false,
    });
    expect(services.pause).toHaveBeenCalledTimes(2);
  });

  it.each<[string, string, Job[], string[]]>([
    ["failed", "failure", [{ ...abandoned, conclusion: "failure", runner_id: 9 }], [reason]],
    ["stopped after it started", "cancelled", [{ ...abandoned, runner_id: 9 }], [reason]],
    ["was cancelled by someone", "cancelled", [abandoned], ["The run was canceled by @someone."]],
    ["was skipped", "skipped", [{ ...abandoned, name: "desktop" }], [reason]],
    ["is ambiguous", "cancelled", [abandoned, abandoned], [reason]],
  ])("blocks a merge when the macOS job %s", async (_name, desktop, jobs, messages) => {
    await expect(requireChecks(needs({ desktop }), github(jobs, messages))).rejects.toThrow(
      `desktop=${desktop}`
    );
  });

  it.each(["audit", "quality", "docker"])(
    "still blocks a merge when %s did not succeed",
    async (name) => {
      for (const result of ["failure", "cancelled", "skipped"]) {
        const services = github([abandoned]);
        await expect(
          requireChecks(needs({ [name]: result, desktop: "cancelled" }), services)
        ).rejects.toThrow(`${name}=${result}`);
        expect(services.jobs).not.toHaveBeenCalled();
      }
    }
  );

  it("blocks a merge when a check is missing or GitHub does not answer", async () => {
    await expect(requireChecks({ audit: { result: "success" } }, github([]))).rejects.toThrow(
      "docker=missing"
    );
    const services = github([abandoned]);
    services.jobs.mockImplementation(() => {
      throw new Error("HTTP 503");
    });
    await expect(requireChecks(needs({ desktop: "cancelled" }), services)).rejects.toThrow("503");
  });
});
