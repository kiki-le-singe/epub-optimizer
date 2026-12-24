import { spawn } from "node:child_process";
import path from "node:path";

export interface LaunchContext {
  host: string;
  interactive: boolean;
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
}

/** Only a person at this computer wants a browser: not a container, a script, CI or a remote shell. */
export function canOpenBrowser({ host, interactive, env, platform }: LaunchContext): boolean {
  if (host !== "127.0.0.1" || !interactive || env.CI) return false;
  if (env.SSH_CONNECTION || env.SSH_TTY) return false;
  const desktop = platform === "darwin" || platform === "win32";
  return desktop || Boolean(env.DISPLAY || env.WAYLAND_DISPLAY);
}

/** System command that opens an address in the default browser, without a shell. */
export function browserCommand(
  url: string,
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv
): [string, string[]] {
  if (platform === "darwin") return ["/usr/bin/open", [url]];
  if (platform === "win32")
    return [
      // A bare name would first be searched in the current folder.
      path.win32.join(env.SystemRoot ?? "C:\\Windows", "System32", "rundll32.exe"),
      ["url.dll,FileProtocolHandler", url],
    ];
  return ["xdg-open", [url]];
}

/** Best effort: the address is printed anyway, so a missing browser is not an error. */
export function openBrowser(
  url: string,
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env
): void {
  const [command, args] = browserCommand(url, platform, env);
  // Its own process group: Ctrl+C stops the interface, not a browser started here.
  const child = spawn(command, args, { stdio: "ignore", detached: platform !== "win32" });
  child.once("error", () => undefined);
  child.unref();
}
