// The start folder of a daemon start: `<workspace>/.nimbo/start-<pid>-<random>/` (0700, its files 0600),
// or `<tmp>/nimbo-start-<pid>-<random>/` when `.jsnb` cannot be made there.
import { writeFileSync } from "node:fs";
import { lstat, mkdir, mkdtemp, open, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { DaemonStartFailed } from "./daemonErrors.js";
import { moveInto, recordFile } from "./startRecord.js";
import { sweepStartFolders } from "./sweep.js";

/** `<workspace>/.jsnb`, made when missing, or undefined when it is not a real folder (a file there, a link). */
async function jsnbFolder(workspace: string): Promise<string | undefined> {
  const jsnb = join(workspace, ".nimbo");
  try {
    await mkdir(jsnb, { recursive: true });
    const stats = await lstat(jsnb);
    return stats.isDirectory() && !stats.isSymbolicLink() ? jsnb : undefined;
  } catch {
    return undefined;
  }
}

async function startFolder(workspace: string, jsnb: string | undefined): Promise<string> {
  const pid = String(process.pid);
  if (jsnb !== undefined) {
    try {
      return await mkdtemp(join(jsnb, `start-${pid}-`));
    } catch {
      // the temp folder is tried next
    }
  }
  const temp = tmpdir();
  try {
    return await mkdtemp(join(temp, `nimbo-start-${pid}-`));
  } catch (error) {
    const code = String(Reflect.get(Object(error), "code") ?? "unknown");
    const where = jsnb === undefined ? temp : `${jsnb} or ${temp}`;
    const data = { workspace, reason: "StartFolderFailed", exitCode: null, signal: null };
    const said = `no start folder could be made in ${where} (${code}). Free some space or fix the folder's permissions, then try again.`;
    throw new DaemonStartFailed(data, said, { cause: error });
  }
}

/** The stderr file of a daemon about to start for `workspace`, in a start folder until the daemon listens. */
export async function stderrFile(workspace: string) {
  const jsnb = await jsnbFolder(workspace);
  await sweepStartFolders(jsnb, workspace);
  const dir = await startFolder(workspace, jsnb);
  const record = (daemon?: number): void => {
    const content = daemon === undefined ? { workspace } : { workspace, pid: daemon };
    writeFileSync(join(dir, recordFile), JSON.stringify(content), { mode: 0o600 });
  };
  record();
  const path = join(dir, "stderr.log");
  const handle = await open(path, "w", 0o600);
  const removeDir = async (): Promise<void> => {
    try {
      await rm(dir, { recursive: true, force: true });
    } catch {
      // Windows keeps a file the daemon has open: it stays, and a later start sweeps it.
    }
  };
  return {
    fd: handle.fd,
    close: () => handle.close(),
    read: () => readFile(path, "utf8"),
    record: (daemon: number | undefined): void => {
      if (daemon !== undefined) record(daemon);
    },
    remove: removeDir,
    keep: async (): Promise<void> => {
      if (await moveInto(path, workspace, { copy: false })) await removeDir();
    },
  };
}
