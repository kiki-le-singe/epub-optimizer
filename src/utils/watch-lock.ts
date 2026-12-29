import fs from "fs-extra";
import path from "node:path";
import { open } from "node:fs/promises";
import { constants } from "node:fs";
import { spawnSync } from "node:child_process";
import type { FileHandle } from "node:fs/promises";

export interface KernelWatchLock {
  identity: string;
  release(): Promise<void>;
}

/** Linux flock is released by the kernel after process/container death, across PID namespaces. */
export async function acquireKernelWatchLock(output: string): Promise<KernelWatchLock | undefined> {
  if (process.platform !== "linux") return undefined;
  const guard = path.join(output, ".epub-watch.guard");
  let file;
  try {
    file = await open(guard, "wx", 0o600);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    file = await open(guard, constants.O_RDWR | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  }
  let retained = false;
  try {
    const owner = await file.stat();
    if (!owner.isFile() || owner.nlink !== 1) throw new Error("Refusing unsafe watch guard file");
    // fd 3 is a duplicate of our open file description. Linux keeps the lock
    // on our descriptor after the short-lived flock utility exits.
    // https://man7.org/linux/man-pages/man2/flock.2.html
    const result = spawnSync(
      "/usr/bin/flock",
      ["--exclusive", "--nonblock", "--conflict-exit-code", "73", "3"],
      {
        stdio: ["ignore", "pipe", "pipe", file.fd],
        timeout: 5000,
      }
    );
    if ((result.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") return undefined;
    if (result.error || result.status !== 0)
      throw new Error(
        result.status === 73
          ? "Another watcher holds the output guard"
          : "Cannot acquire the Linux watch guard"
      );
    const current = await fs.lstat(guard);
    if (
      !current.isFile() ||
      current.dev !== owner.dev ||
      current.ino !== owner.ino ||
      current.nlink !== 1
    )
      throw new Error("Watch guard identity changed");
    // Some shared mounts emulate process-scoped locks. Prove retention via an
    // independently opened descriptor before relying on it for crash recovery.
    const probe = await open(guard, constants.O_RDWR | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const check = await probe.stat();
      if (check.dev !== owner.dev || check.ino !== owner.ino)
        throw new Error("Watch guard identity changed");
      const competition = spawnSync(
        "/usr/bin/flock",
        ["--exclusive", "--nonblock", "--conflict-exit-code", "73", "3"],
        { stdio: ["ignore", "pipe", "pipe", probe.fd], timeout: 5000 }
      );
      if (competition.error || ![0, 73].includes(competition.status ?? -1))
        throw new Error("Cannot verify retained watch guard");
      if (competition.status === 0) return undefined;
    } finally {
      await probe.close();
    }
    retained = true;
    return { identity: `${owner.dev}:${owner.ino}`, release: () => file.close() };
  } finally {
    if (!retained) await file.close();
  }
}

async function readLockRecord(handle: FileHandle): Promise<{ owner: fs.Stats; text: string }> {
  const owner = await handle.stat();
  if (!owner.isFile() || owner.size > 65536 || owner.nlink !== 1)
    throw new Error("Unsafe watch lock record");
  const bytes = Buffer.alloc(65537);
  const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
  if (bytesRead > 65536) throw new Error("Oversized watch lock record");
  return { owner, text: bytes.subarray(0, bytesRead).toString("utf8") };
}
async function removeSameLock(lock: string, owner: fs.Stats): Promise<void> {
  const current = await fs.lstat(lock);
  if (!current.isFile() || current.dev !== owner.dev || current.ino !== owner.ino)
    throw new Error("Watch lock identity changed");
  await fs.unlink(lock);
}

/** Only modern kernel-backed records can be recovered while holding the same guard. */
export async function clearRecoverableWatchRecord(
  lock: string,
  guardIdentity: string
): Promise<void> {
  let handle;
  try {
    handle = await open(lock, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const { owner, text } = await readLockRecord(handle);
    const record: unknown = JSON.parse(text);
    if (
      !record ||
      typeof record !== "object" ||
      !("method" in record) ||
      record.method !== "linux-flock-v1" ||
      !("guard" in record) ||
      record.guard !== guardIdentity
    )
      throw new Error(
        "Legacy or unknown watch lock requires manual recovery after confirming inactivity"
      );
    await removeSameLock(lock, owner);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  } finally {
    await handle?.close();
  }
}

export const WATCH_LOCK = ".epub-watch.lock";

export const hasWatchLock = (directory: string): Promise<boolean> =>
  fs.lstat(path.join(directory, WATCH_LOCK)).then(
    () => true,
    () => false
  );

/** A process number can be used again: a program of another kind does not hold the folder. */
function isWatcherRunning(pid: unknown): boolean {
  if (typeof pid !== "number" || !Number.isSafeInteger(pid) || pid < 1 || pid === process.pid)
    return false;
  try {
    process.kill(pid, 0);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
  }
  const { status, stdout } = spawnSync("ps", ["-o", "command=", "-p", String(pid)], {
    encoding: "utf8",
    timeout: 5000,
  });
  return status !== 0 || /node|epub/i.test(stdout);
}

/**
 * Removes the lock left by a watcher that was killed, on systems where the kernel cannot tell. Only
 * for a user who confirmed that no program, on any computer, still watches into this directory.
 */
export async function removeAbandonedWatchLock(directory: string): Promise<void> {
  const lock = path.join(directory, WATCH_LOCK);
  const handle = await open(lock, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const { owner, text } = await readLockRecord(handle);
    let pid: unknown;
    try {
      pid = (JSON.parse(text) as { pid?: unknown } | null)?.pid;
    } catch {
      // The watcher was killed before it wrote its record.
    }
    if (isWatcherRunning(pid)) throw new Error("A running program still holds the watch lock");
    await removeSameLock(lock, owner);
  } finally {
    await handle.close();
  }
}
