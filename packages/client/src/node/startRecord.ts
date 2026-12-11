// The start folder's shared parts (startFolder.ts makes one, sweep.ts sweeps them): their names, their
// record `start.json` (the workspace and, once spawned, the daemon's pid), and the move of a daemon's stderr into its
// workspace's `.nimbo/logs`.
import { copyFile, mkdir, readFile, rename, stat } from "node:fs/promises";
import { join } from "node:path";

import { z } from "zod";

/** The start folders' names, in a workspace's `.nimbo` and in the temp folder, with their starter's pid. */
export const inWorkspace = /^start-(\d+)-/;
export const inTemp = /^nimbo-start-(\d+)-/;

/** What a start folder says of its start: the workspace, and the daemon's pid once it is spawned. */
const StartRecord = z.object({
  workspace: z.string(),
  pid: z.number().int().positive().optional(),
});
type StartRecord = z.infer<typeof StartRecord>;

export const recordFile = "start.json";

const codeOf = (error: unknown): unknown =>
  error instanceof Error ? Reflect.get(error, "code") : undefined;

export async function readRecord(dir: string): Promise<StartRecord | undefined> {
  try {
    const parsed = StartRecord.safeParse(JSON.parse(await readFile(join(dir, recordFile), "utf8")));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Moves a daemon's stderr file into `workspace`'s `.nimbo/logs/stderr.log`, the last daemon's file becoming
 * `stderr.previous.log` first. False when it cannot move (another disk for a live daemon, a file in use on Windows).
 */
export async function moveInto(
  path: string,
  workspace: string,
  options: { readonly copy: boolean },
): Promise<boolean> {
  try {
    await stat(path);
  } catch {
    return false;
  }
  const logs = join(workspace, ".nimbo", "logs");
  try {
    await mkdir(logs, { recursive: true });
  } catch {
    return false;
  }
  try {
    await rename(join(logs, "stderr.log"), join(logs, "stderr.previous.log"));
  } catch {
    // No daemon started here before (ENOENT), or its file is in use.
  }
  try {
    await rename(path, join(logs, "stderr.log"));
    return true;
  } catch (error) {
    if (!options.copy || codeOf(error) !== "EXDEV") return false;
    await copyFile(path, join(logs, "stderr.log"));
    return true;
  }
}
