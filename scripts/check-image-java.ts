import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

/**
 * The Docker image ships a Java runtime reduced with jlink from Debian's
 * OpenJDK package. Trivy cannot see that runtime as a Debian package, so this
 * check compares the package and version recorded in the image with the
 * newest build Debian offers for the base pinned in the Dockerfile. A newer
 * build means the image needs a rebuild to receive its security fixes.
 */

export const PACKAGE_FILE = "/opt/java/debian-package";
export const VERSION_FILE = "/opt/java/debian-package-version";
/** Package used by images that predate PACKAGE_FILE (3.21.x, Debian 12). */
export const LEGACY_PACKAGE = "openjdk-17-jdk-headless";

export type JavaStatus =
  | { state: "current"; javaPackage: string; shipped: string; available: string }
  | { state: "outdated"; javaPackage: string; shipped: string; available: string }
  | { state: "unknown"; javaPackage?: string; shipped?: string; reason: string };

export type Runner = (args: string[]) => string;

/** Debian base of the Java build stage, as pinned in the Dockerfile. */
export function readJavaBase(dockerfile: string): string {
  const match = dockerfile.match(/^FROM\s+(debian:\S+@sha256:[0-9a-f]{64})\s+AS\s+jre\s*$/im);
  if (!match?.[1]) throw new Error("The Dockerfile has no pinned Debian `jre` stage.");
  return match[1];
}

/** The `Candidate:` line of `apt-cache policy`, or undefined when Debian has none. */
export function parseCandidate(policy: string): string | undefined {
  const candidate = policy.match(/^\s*Candidate:\s*(\S+)\s*$/m)?.[1];
  return candidate && candidate !== "(none)" ? candidate : undefined;
}

// Version strings are passed as arguments, never interpolated into the script.
const COMPARE_SCRIPT = `apt-get update -qq >/dev/null 2>&1 || exit 4
policy=$(apt-cache policy "$2")
printf '%s\\n' "$policy"
candidate=$(printf '%s\\n' "$policy" | sed -n 's/^ *Candidate: *//p')
[ -n "$candidate" ] && [ "$candidate" != "(none)" ] || exit 3
if dpkg --compare-versions "$1" lt "$candidate"; then echo "STATUS outdated"; else echo "STATUS current"; fi`;

/** Docker's exit status, without echoing the comparison script. */
function exitDescription(error: unknown): string {
  const status = (error as { status?: unknown }).status;
  if (typeof status === "number") {
    return status === 3 ? "the package is not available there" : `docker exited with ${status}`;
  }
  return error instanceof Error ? (error.message.split("\n")[0] ?? "unknown error") : String(error);
}

export function checkImageJava(image: string, javaBase: string, run: Runner): JavaStatus {
  let javaPackage = LEGACY_PACKAGE;
  try {
    javaPackage = run(["run", "--rm", "--entrypoint", "cat", image, PACKAGE_FILE]).trim();
  } catch {
    // Images before 3.22.0 do not record the package name.
  }
  if (!/^openjdk-\d+-jdk-headless$/.test(javaPackage)) {
    return { state: "unknown", reason: `Unexpected Java package: ${JSON.stringify(javaPackage)}` };
  }

  let shipped: string;
  try {
    shipped = run(["run", "--rm", "--entrypoint", "cat", image, VERSION_FILE]).trim();
  } catch {
    // Images before the reduced runtime installed Debian's JRE package directly.
    try {
      shipped = run([
        "run",
        "--rm",
        "--entrypoint",
        "dpkg-query",
        image,
        "-W",
        "-f",
        "${Version}",
        "openjdk-17-jre-headless",
      ]).trim();
    } catch {
      return {
        state: "unknown",
        javaPackage,
        reason: `${image} records no Debian OpenJDK version.`,
      };
    }
  }
  if (!/^[0-9][\w.+~:-]*$/.test(shipped)) {
    return {
      state: "unknown",
      javaPackage,
      reason: `Unexpected Java package version: ${JSON.stringify(shipped)}`,
    };
  }

  let output: string;
  try {
    output = run(["run", "--rm", javaBase, "sh", "-c", COMPARE_SCRIPT, "sh", shipped, javaPackage]);
  } catch (error) {
    // An image built on another Debian release than the pinned base lands here too.
    return {
      state: "unknown",
      javaPackage,
      shipped,
      reason: `Could not read ${javaPackage} from ${javaBase} (${exitDescription(error)}).`,
    };
  }
  const available = parseCandidate(output);
  const state = output.match(/^STATUS (current|outdated)$/m)?.[1];
  if (!available || !state) {
    return {
      state: "unknown",
      javaPackage,
      shipped,
      reason: `Unexpected apt-cache output for ${javaPackage}.`,
    };
  }
  return { state: state as "current" | "outdated", javaPackage, shipped, available };
}

export function describe(status: JavaStatus): string {
  switch (status.state) {
    case "current":
      return `Java runtime is Debian's latest ${status.javaPackage} build (${status.shipped}).`;
    case "outdated":
      return `Java runtime is ${status.javaPackage} ${status.shipped}; Debian now provides ${status.available}. Rebuild the image to receive its fixes.`;
    default:
      return `Java runtime could not be checked: ${status.reason}`;
  }
}

const dockerRunner: Runner = (args) =>
  execFileSync("docker", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const image = process.argv[2];
  if (!image) {
    console.error("Usage: check-image-java.ts <image> [Dockerfile]");
    process.exit(2);
  }
  const base = readJavaBase(fs.readFileSync(process.argv[3] ?? "Dockerfile", "utf8"));
  const status = checkImageJava(image, base, dockerRunner);
  const message = describe(status);
  if (status.state === "current") console.log(message);
  else console.error(message);
  process.exitCode = status.state === "current" ? 0 : status.state === "outdated" ? 1 : 2;
}
