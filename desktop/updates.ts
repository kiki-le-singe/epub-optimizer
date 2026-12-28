import fs from "node:fs/promises";

const REPOSITORY = "kiki-le-singe/epub-optimizer";
export const LATEST_RELEASE = `https://api.github.com/repos/${REPOSITORY}/releases/latest`;
const DAY = 24 * 60 * 60 * 1000;

/** File of a release that installs this application; the name stays the same in every release. */
export const installerName = (arch: string): string => `EPUB-Optimizer-mac-${arch}.dmg`;

const numbers = (version: string): number[] | undefined =>
  /^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(version) ? version.split(".").map(Number) : undefined;

/** Compares stable versions; a prerelease such as 3.34.0-rc.1 comes before 3.34.0. */
export function isNewer(candidate: string, current: string): boolean {
  const next = numbers(candidate);
  const [stable = "", prerelease] = current.split("-", 2);
  const now = numbers(stable);
  if (!next || !now) return false;
  for (const [index, part] of next.entries()) if (part !== now[index]) return part > now[index]!;
  return prerelease !== undefined;
}

/** Version of a published release that offers this application, from GitHub's answer. */
export function installableVersion(release: unknown, arch: string): string | undefined {
  const { tag_name, draft, prerelease, assets } = Object(release) as Record<string, unknown>;
  const version = typeof tag_name === "string" ? tag_name.replace(/^v/, "") : "";
  if (!numbers(version) || draft || prerelease || !Array.isArray(assets)) return undefined;
  const offered = assets.some((asset) => Object(asset).name === installerName(arch));
  return offered ? version : undefined;
}

/** Built here rather than read from the answer: only this project's pages can be opened. */
export const downloadPage = (version: string): string =>
  `https://github.com/${REPOSITORY}/releases/tag/v${version}`;

/** Asks GitHub for the latest release; nothing about the user or the books is sent. */
export async function findNewVersion(
  current: string,
  arch: string,
  request: (url: string, init: RequestInit) => Promise<Response>
): Promise<string | undefined> {
  const response = await request(LATEST_RELEASE, {
    headers: { Accept: "application/vnd.github+json" },
    credentials: "omit",
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`GitHub answered ${response.status}.`);
  const version = installableVersion(await response.json(), arch);
  return version && isNewer(version, current) ? version : undefined;
}

export interface UpdateSettings {
  /** Whether to look for a new version when the application starts. */
  atStart: boolean;
  /** Time before which the application does not look again by itself. */
  next: number;
}

export async function readUpdateSettings(file: string): Promise<UpdateSettings> {
  try {
    const { atStart, next } = Object(JSON.parse(await fs.readFile(file, "utf8")));
    return { atStart: atStart !== false, next: Number.isFinite(next) ? next : 0 };
  } catch {
    return { atStart: true, next: 0 };
  }
}

export async function saveUpdateSettings(file: string, settings: UpdateSettings): Promise<void> {
  await fs.writeFile(file, JSON.stringify(settings));
}

/** At most one check a day; a clock moved backwards must not block the checks for long. */
export function shouldCheck({ atStart, next }: UpdateSettings, now: number): boolean {
  return atStart && (now >= next || next - now > 7 * DAY);
}
export const tomorrow = (now: number): number => now + DAY;
/** "Later" waits a week before asking again. */
export const nextWeek = (now: number): number => now + 7 * DAY;
