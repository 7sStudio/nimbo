// A daemon that server.json names, whose process lives but does not answer.
import type { ServerFile } from "@jsnb/core";

import { isOwnDaemon } from "./daemonProcess.js";
import { isAlive, readServerFile } from "./serverFile.js";

/** The server.json of a daemon of `workspace` that lives but did not answer the probe, or undefined. */
export async function silentDaemon(workspace: string): Promise<ServerFile | undefined> {
  const file = await readServerFile(workspace).catch(() => undefined);
  if (file === undefined || !isAlive(file.pid)) return undefined;
  return (await isOwnDaemon(file, workspace)) ? file : undefined;
}
