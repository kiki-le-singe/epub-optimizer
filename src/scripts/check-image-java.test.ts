import fs from "node:fs";
import { describe, expect, it } from "vitest";
import {
  checkImageJava,
  describe as describeStatus,
  LEGACY_PACKAGE,
  PACKAGE_FILE,
  parseCandidate,
  readJavaBase,
  VERSION_FILE,
  type Runner,
} from "../../scripts/check-image-java.js";

const base = "debian:trixie-slim@sha256:" + "a".repeat(64);
const policy = (name: string, candidate: string) => `${name}:
  Installed: (none)
  Candidate: ${candidate}
  Version table:
     ${candidate} 500
`;

/** A fake docker: the image answers with its records, Debian with a candidate. */
function docker(options: {
  javaPackage?: string;
  recorded?: string;
  legacyPackage?: string;
  candidate?: string;
  status?: "current" | "outdated";
  debianFails?: boolean;
}): { run: Runner; calls: string[][] } {
  const calls: string[][] = [];
  const run: Runner = (args) => {
    calls.push(args);
    if (args.includes(PACKAGE_FILE)) {
      if (options.javaPackage === undefined) throw new Error("No such file");
      return options.javaPackage + "\n";
    }
    if (args.includes(VERSION_FILE)) {
      if (options.recorded === undefined) throw new Error("No such file");
      return options.recorded + "\n";
    }
    if (args.includes("dpkg-query")) {
      if (options.legacyPackage === undefined) throw new Error("not installed");
      return options.legacyPackage;
    }
    if (options.debianFails) throw new Error("network unreachable");
    const name = args.at(-1) ?? "";
    return policy(name, options.candidate ?? "(none)") + `STATUS ${options.status ?? "current"}\n`;
  };
  return { run, calls };
}

describe("Java runtime freshness check", () => {
  it("reads the pinned Debian base of the jre stage from the repository Dockerfile", () => {
    expect(readJavaBase(fs.readFileSync("Dockerfile", "utf8"))).toMatch(
      /^debian:trixie-slim@sha256:[0-9a-f]{64}$/
    );
    expect(() => readJavaBase("FROM debian:trixie-slim AS jre")).toThrow("no pinned Debian");
  });

  it("parses apt-cache candidates and treats (none) as missing", () => {
    expect(parseCandidate(policy("p", "21.0.13.1+2-1~deb13u1"))).toBe("21.0.13.1+2-1~deb13u1");
    expect(parseCandidate(policy("p", "(none)"))).toBeUndefined();
    expect(parseCandidate("")).toBeUndefined();
  });

  it("compares the package recorded in the image with Debian's latest build", () => {
    const { run, calls } = docker({
      javaPackage: "openjdk-21-jdk-headless",
      recorded: "21.0.13.1+2-1~deb13u1",
      candidate: "21.0.13.1+2-1~deb13u1",
    });

    const status = checkImageJava("img", base, run);

    expect(status).toEqual({
      state: "current",
      javaPackage: "openjdk-21-jdk-headless",
      shipped: "21.0.13.1+2-1~deb13u1",
      available: "21.0.13.1+2-1~deb13u1",
    });
    expect(describeStatus(status)).toBe(
      "Java runtime is Debian's latest openjdk-21-jdk-headless build (21.0.13.1+2-1~deb13u1)."
    );
    expect(calls[0]).toEqual(["run", "--rm", "--entrypoint", "cat", "img", PACKAGE_FILE]);
    expect(calls[1]).toEqual(["run", "--rm", "--entrypoint", "cat", "img", VERSION_FILE]);
    // Package and version reach the comparison as arguments, not inside the shell script.
    expect(calls[2]?.slice(0, 3)).toEqual(["run", "--rm", base]);
    expect(calls[2]?.slice(-3)).toEqual(["sh", "21.0.13.1+2-1~deb13u1", "openjdk-21-jdk-headless"]);
    expect(calls[2]?.[4]).not.toMatch(/21\.0|openjdk/);
  });

  it("defaults to Java 17 for images without a package record, including Debian's JRE package", () => {
    const { run, calls } = docker({
      legacyPackage: "17.0.21+9-1~deb12u1",
      candidate: "17.0.21.1+2-1~deb12u1",
      status: "outdated",
    });

    const status = checkImageJava("ghcr.io/example/epub:3.20.2", base, run);

    expect(status).toEqual({
      state: "outdated",
      javaPackage: LEGACY_PACKAGE,
      shipped: "17.0.21+9-1~deb12u1",
      available: "17.0.21.1+2-1~deb12u1",
    });
    expect(calls.at(-1)?.at(-1)).toBe("openjdk-17-jdk-headless");
    expect(describeStatus(status)).toContain("Rebuild the image");
  });

  it("is unknown, never current, when a record or Debian's answer is missing or malformed", () => {
    expect(checkImageJava("img", base, docker({}).run)).toMatchObject({
      state: "unknown",
      reason: expect.stringContaining("records no Debian OpenJDK version"),
    });
    expect(
      checkImageJava("img", base, docker({ javaPackage: "evil; rm -rf /", recorded: "1" }).run)
    ).toMatchObject({
      state: "unknown",
      reason: expect.stringContaining("Unexpected Java package"),
    });
    expect(checkImageJava("img", base, docker({ recorded: "1.0; rm -rf /" }).run)).toMatchObject({
      state: "unknown",
      reason: expect.stringContaining("Unexpected Java package version"),
    });
    // A Debian 12 image against the Debian 13 base: the package is not found there.
    expect(
      checkImageJava("img", base, docker({ recorded: "17.0.21", debianFails: true }).run)
    ).toMatchObject({ state: "unknown", shipped: "17.0.21", javaPackage: LEGACY_PACKAGE });
    expect(checkImageJava("img", base, docker({ recorded: "17.0.21" }).run)).toMatchObject({
      state: "unknown",
      reason: expect.stringContaining("Unexpected apt-cache output"),
    });
  });
});
