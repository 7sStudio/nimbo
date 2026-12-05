// The daemon's own workspace services over a temporary folder, for the tests that drive the workspace
// below the RPC layer (its notebooks table, its query engines): the built kernel, real files, a log that says nothing.
import { createIds } from "@jsnb/test-tools/ids";
import { kernelEntry } from "@jsnb/test-tools/kernel";
import type { Workspace as Folder } from "@jsnb/test-tools/workspace";

import { join } from "node:path";

import { createEventBus } from "../events/bus.js";
import type { Log } from "../events/log.js";
import { openSecretsMeta } from "../files/secrets/meta.js";
import { createDaemonRedactor } from "../files/secrets/redactor.js";
import { openTrust } from "../files/secrets/trust.js";
import { prepareJsnbDir, resolveWorkspace } from "../files/workspaceDir.js";
import type { Workspace } from "../notebook/workspace/workspace.js";
import { openWorkspace } from "../notebook/workspace/workspace.js";

/** A log that drops every line. */
export const quiet: Log = {
  error: () => undefined,
  warn: () => undefined,
  info: () => undefined,
  debug: () => undefined,
  child: () => quiet,
};

/** The workspace services of `folder`, as the daemon opens them; the test closes them. */
export async function openTestWorkspace(folder: Folder): Promise<Workspace> {
  const now = () => new Date();
  const root = await resolveWorkspace(folder.dir);
  const jsnb = await prepareJsnbDir(root);
  const userConfigDir = folder.path(".user");
  const secretsMeta = openSecretsMeta(jsnb.dir, openTrust(userConfigDir, root));
  return openWorkspace({
    facts: { root, serverVersion: "0.0.0", pid: process.pid, startedAt: "s" },
    jsnb,
    userConfigDir,
    bus: createEventBus(now),
    log: quiet,
    ids: createIds(1),
    now,
    port: () => 0,
    kernelEntry,
    redactor: createDaemonRedactor(join(root, ".env"), [], { meta: secretsMeta }),
    secretsMeta,
    launcher: { node: process.execPath, entry: undefined },
  });
}
