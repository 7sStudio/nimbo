// The daemon that took a foreground daemon's workspace over (Restart to Update: the daemon exits 5 once the new
// version's daemon, or its own again, serves the workspace). The terminal stays with it: its pid comes from
// server.json, the signals the CLI hears go to it, its stderr file (`.nimbo/logs/stderr.log`, where a daemon started
// detached writes, its log echoed there in the foreground) is followed line by line, and the CLI returns once it ends,
// or follows the next one when it too hands over.
import { open } from "node:fs/promises";
import { join } from "node:path";

import { isAlive, readServerFile } from "@jsnb/client/node";

/** The exit code of a daemon that handed its workspace over to another. */
export const handedOverCode = 5;

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/** The live daemon server.json names now, other than `pid`; undefined when none comes within a few seconds. */
export async function successorOf(
  workspace: string,
  pid: number,
): Promise<{ readonly pid: number; readonly version: string; readonly port: number } | undefined> {
  for (let tries = 0; tries < 40; tries += 1) {
    const file = await readServerFile(workspace).catch(() => undefined);
    if (file !== undefined && file.pid !== pid && isAlive(file.pid))
      return { pid: file.pid, version: file.version, port: file.port };
    await sleep(250);
  }
  return undefined;
}

/** Follows the stderr file of the daemon `pid` until it ends, each complete line to `line`. */
export async function followDaemon(
  workspace: string,
  pid: number,
  line: (text: string) => Promise<void>,
): Promise<void> {
  const file = join(workspace, ".nimbo", "logs", "stderr.log");
  const handle = await open(file, "r").catch(() => undefined);
  let offset = 0;
  let rest = "";
  const buffer = Buffer.alloc(64 * 1024);
  try {
    for (;;) {
      const running = isAlive(pid);
      for (;;) {
        const read = (await handle?.read(buffer, 0, buffer.length, offset))?.bytesRead ?? 0;
        if (read === 0) break;
        offset += read;
        const text = rest + buffer.toString("utf8", 0, read);
        const lines = text.split("\n");
        rest = lines.pop() ?? "";
        for (const each of lines) await line(each);
      }
      if (!running) break;
      await sleep(250);
    }
    if (rest !== "") await line(rest);
  } finally {
    await handle?.close();
  }
}
