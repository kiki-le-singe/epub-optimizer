import fs from "node:fs";
import { describe, expect, it } from "vitest";
import {
  checkImageJava,
  describe as describeStatus,
  parseCandidate,
  readJavaBase,
  VERSION_FILE,
  type Runner,
} from "../../scripts/check-image-java.js";

const base = "debian:bookworm-slim@sha256:" + "a".repeat(64);
const policy = (candidate: string) => `openjdk-17-jdk-headless:
  Installed: (none)
  Candidate: ${candidate}
  Version table:
     ${candidate} 500
`;

/** A fake docker: the image answers with its recorded version, Debian with a candidate. */
function docker(options: {
  recorded?: string;
  legacyPackage?: string;
  candidate?: string;
  status?: "current" | "outdated";
  debianFails?: boolean;
}): { run: Runner; calls: string[][] } {
  const calls: string[][] = [];
  const run: Runner = (args) => {
    calls.push(args);
    if (args.includes("cat")) {
      if (options.recorded === undefined) throw new Error("No such file");
      return options.recorded + "\n";
    }
    if (args.includes("dpkg-query")) {
      if (options.legacyPackage === undefined) throw new Error("not installed");
      return options.legacyPackage;
    }
    if (options.debianFails) throw new Error("network unreachable");
    return policy(options.candidate ?? "(none)") + `STATUS ${options.status ?? "current"}\n`;
  };
  return { run, calls };
}

describe("Java runtime freshness check", () => {
  it("reads the pinned Debian base of the jre stage from the repository Dockerfile", () => {
    expect(readJavaBase(fs.readFileSync("Dockerfile", "utf8"))).toMatch(
      /^debian:bookworm-slim@sha256:[0-9a-f]{64}$/
    );
    expect(() => readJavaBase("FROM debian:bookworm-slim AS jre")).toThrow("no pinned Debian");
  });

  it("parses apt-cache candidates and treats (none) as missing", () => {
    expect(parseCandidate(policy("17.0.21.1+2-1~deb12u1"))).toBe("17.0.21.1+2-1~deb12u1");
    expect(parseCandidate(policy("(none)"))).toBeUndefined();
    expect(parseCandidate("")).toBeUndefined();
  });

  it("reports an image built from Debian's latest OpenJDK as current", () => {
    const { run, calls } = docker({
      recorded: "17.0.21.1+2-1~deb12u1",
      candidate: "17.0.21.1+2-1~deb12u1",
    });

    const status = checkImageJava("img", base, run);

    expect(status).toEqual({
      state: "current",
      shipped: "17.0.21.1+2-1~deb12u1",
      available: "17.0.21.1+2-1~deb12u1",
    });
    expect(calls[0]).toEqual(["run", "--rm", "--entrypoint", "cat", "img", VERSION_FILE]);
    // The version reaches the comparison as an argument, not inside the shell script.
    expect(calls[1]?.slice(0, 3)).toEqual(["run", "--rm", base]);
    expect(calls[1]?.slice(-3)).toEqual(["sh", "17.0.21.1+2-1~deb12u1", "openjdk-17-jdk-headless"]);
    expect(calls[1]?.[4]).not.toContain("17.0.21");
  });

  it("reports an older build as outdated, including legacy images with Debian's JRE package", () => {
    const { run } = docker({
      legacyPackage: "17.0.21+9-1~deb12u1",
      candidate: "17.0.21.1+2-1~deb12u1",
      status: "outdated",
    });

    const status = checkImageJava("ghcr.io/example/epub:3.20.2", base, run);

    expect(status).toEqual({
      state: "outdated",
      shipped: "17.0.21+9-1~deb12u1",
      available: "17.0.21.1+2-1~deb12u1",
    });
    expect(describeStatus(status)).toContain("Rebuild the image");
  });

  it("is unknown, never current, when the version or Debian's answer is missing or malformed", () => {
    expect(checkImageJava("img", base, docker({}).run)).toMatchObject({
      state: "unknown",
      reason: expect.stringContaining("records no Debian OpenJDK version"),
    });
    expect(checkImageJava("img", base, docker({ recorded: "1.0; rm -rf /" }).run)).toMatchObject({
      state: "unknown",
      reason: expect.stringContaining("Unexpected Java package version"),
    });
    expect(
      checkImageJava("img", base, docker({ recorded: "17.0.21", debianFails: true }).run)
    ).toMatchObject({ state: "unknown", shipped: "17.0.21" });
    expect(checkImageJava("img", base, docker({ recorded: "17.0.21" }).run)).toMatchObject({
      state: "unknown",
      reason: expect.stringContaining("Unexpected apt-cache output"),
    });
  });
});
