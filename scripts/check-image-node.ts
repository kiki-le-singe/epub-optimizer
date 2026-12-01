import { execFileSync } from "node:child_process";
import path from "node:path";
import { pathToFileURL } from "node:url";

/**
 * Node.js comes from the digest-pinned `node` base image, not from Debian
 * packages: rebuilding the image does not update it, and image scanners do
 * not report the runtime itself. This check compares the image's Node.js with
 * the release list of nodejs.org and reports security releases of the same
 * major line that the image predates.
 */

export const RELEASES_URL = "https://nodejs.org/dist/index.json";

export interface NodeRelease {
  version: string;
  date?: string;
  security?: boolean;
}

export type NodeStatus =
  | { state: "current"; shipped: string; latest: string }
  | { state: "outdated"; shipped: string; latest: string; security: NodeRelease[] }
  | { state: "unknown"; shipped?: string; reason: string };

function parseVersion(version: string): [number, number, number] | undefined {
  const match = version.trim().match(/^v?(\d+)\.(\d+)\.(\d+)$/);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : undefined;
}

function compare(a: [number, number, number], b: [number, number, number]): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

/** Security releases of the image's major line that are newer than the image's Node.js. */
export function evaluateNode(shipped: string, releases: NodeRelease[]): NodeStatus {
  const current = parseVersion(shipped);
  if (!current)
    return { state: "unknown", reason: `Unexpected Node.js version: ${JSON.stringify(shipped)}` };
  const sameLine = releases
    .map((release) => ({ release, version: parseVersion(release.version) }))
    .filter(
      (entry): entry is { release: NodeRelease; version: [number, number, number] } =>
        entry.version !== undefined && entry.version[0] === current[0]
    )
    .sort((a, b) => compare(b.version, a.version));
  const latest = sameLine[0];
  if (!latest) {
    return {
      state: "unknown",
      shipped,
      reason: `No Node.js ${current[0]} release in the release list.`,
    };
  }
  const security = sameLine
    .filter((entry) => entry.release.security === true && compare(entry.version, current) > 0)
    .map((entry) => entry.release)
    .reverse();
  const latestVersion = latest.release.version;
  return security.length > 0
    ? { state: "outdated", shipped, latest: latestVersion, security }
    : { state: "current", shipped, latest: latestVersion };
}

export function describe(status: NodeStatus): string {
  switch (status.state) {
    case "current":
      return `Node.js ${status.shipped} has no newer security release in its line (latest ${status.latest}).`;
    case "outdated":
      return `Node.js ${status.shipped} predates security release(s) ${status.security
        .map((release) => release.version + (release.date ? ` (${release.date})` : ""))
        .join(
          ", "
        )}; latest is ${status.latest}. Update the digest-pinned node base image in the Dockerfile, then release: a rebuild alone keeps the same Node.js.`;
    default:
      return `Node.js could not be checked: ${status.reason}`;
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const image = process.argv[2];
  if (!image) {
    console.error("Usage: check-image-node.ts <image>");
    process.exit(2);
  }
  let status: NodeStatus;
  try {
    const shipped = execFileSync(
      "docker",
      ["run", "--rm", "--entrypoint", "node", image, "--version"],
      {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      }
    ).trim();
    const response = await fetch(RELEASES_URL, { signal: AbortSignal.timeout(30_000) });
    if (!response.ok) throw new Error(`${RELEASES_URL} answered ${response.status}`);
    status = evaluateNode(shipped, (await response.json()) as NodeRelease[]);
  } catch (error) {
    status = { state: "unknown", reason: error instanceof Error ? error.message : String(error) };
  }
  const message = describe(status);
  if (status.state === "current") console.log(message);
  else console.error(message);
  process.exitCode = status.state === "current" ? 0 : status.state === "outdated" ? 1 : 2;
}
