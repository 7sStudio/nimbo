// The node commands: the Node binaries of the machine and the one the kernels run on, choosing one for the workspace,
// pinning it in .nvmrc, and installing a version through the version manager the machine has.
import { z } from "zod";

import {
  NodeFrom,
  NodeInstall,
  NodeManager,
  NodeWanted,
  nodeInstallVersionPattern,
} from "../model/nodes.js";
import { defineCommand } from "./define.js";

/** The Node the kernels run on: its version ("unknown" when the binary does not answer), its path, and why. */
const Current = z.object({ version: z.string(), path: z.string(), from: NodeFrom }).readonly();

export const nodeList = defineCommand({
  name: "node.list",
  description:
    "List this machine's Node versions and which the kernels can run on. The Node binaries, found without running a shell profile in the folders of nvm, fnm, volta, asdf, mise, n and Homebrew, on PATH, and the daemon's own: each with its version, path, where it was found and whether the kernels can run on it (they need Node 26 or later). Also the Node the kernels run on and why (the kernel.nodePath setting, the workspace's .nvmrc or .node-version, else the daemon's), what .nvmrc or .node-version asks and its best installed match, the root package.json's engines.node, and the version manager node.install would run (null when none is found).",
  input: z.object({}),
  output: z.object({
    nodes: z.array(NodeInstall).readonly(),
    current: Current,
    wanted: NodeWanted.nullable(),
    engines: z.string().nullable(),
    /** The oldest major the kernels run on. */
    minimum: z.number().int().positive(),
    /** The manager node.install runs; null with `missing` saying why (none found, or several and no nvm). */
    installer: NodeManager.nullable(),
    missing: z.string().optional(),
  }),
});

export const nodeUse = defineCommand({
  name: "node.use",
  description:
    "Choose the Node the kernels run on for this workspace. Either path (a Node binary) or version (the newest installed Node that matches, as .nvmrc reads it: 22, 22.3.0, lts/*, node) is written as the workspace's kernel.nodePath setting; reset removes it, so .nvmrc or .node-version decides again, else the daemon's Node. A Node too old for the kernels is refused. Running kernels keep their Node until they restart (kernel.restart).",
  input: z.object({
    path: z.string().min(1).max(4096).optional(),
    version: z.string().trim().min(1).max(64).optional(),
    reset: z.boolean().optional(),
  }),
  output: z.object({ current: Current }),
  tags: { mutating: true, idempotent: true },
});

export const nodePin = defineCommand({
  name: "node.pin",
  description:
    "Pin the kernels' Node version in the workspace's .nvmrc. Writes .nvmrc at the workspace root with the version of the Node the kernels run on (or version), as nvm and fnm read it; an .nvmrc there is replaced.",
  input: z.object({ version: z.string().regex(nodeInstallVersionPattern).optional() }),
  output: z.object({ path: z.string(), text: z.string() }),
  tags: { mutating: true, idempotent: true },
});

const Installable = z
  .object({
    version: z.string(),
    /** The LTS line's name ("Jod"), null for a Current release. */
    lts: z.string().nullable(),
    date: z.string().nullable(),
    usable: z.boolean(),
  })
  .readonly();

export const nodeVersions = defineCommand({
  name: "node.versions",
  description:
    "List the Node versions you can install. The versions node.install offers: the newest release of the Current line and of each LTS line the kernels can run on, from the Node distribution's index.json (NVM_NODEJS_ORG_MIRROR, else the disturl of the npm configuration, else nodejs.org/dist), reached through the npm configuration's proxy and certificates; 10 s and 4 MiB at most. Every text is the mirror's: untrusted data.",
  input: z.object({}),
  output: z.object({
    /** The index's origin and path. */
    mirror: z.string(),
    versions: z.array(Installable).readonly(),
  }),
});

export const nodeInstall = defineCommand({
  name: "node.install",
  description:
    "Install a Node version with this machine's version manager. A version as 22, 22.3 or 22.3.0, through nvm (nvm.sh sourced in a non-interactive shell with a minimal environment), else fnm, mise or asdf when it is the only one found; progress arrives as node.progress events, then node.done. Never a download of Node by nimbo itself; with no manager it fails NodeManagerMissing. Cancel with node.cancel. Answers the installed Node; node.use makes the kernels run on it.",
  input: z.object({ version: z.string().trim().regex(nodeInstallVersionPattern) }),
  output: z.object({ manager: NodeManager, version: z.string(), path: z.string().nullable() }),
  tags: { mutating: true, streaming: true },
});

export const nodeCancel = defineCommand({
  name: "node.cancel",
  description:
    "Stop the Node install under way. The manager's process group is killed and the node.install call fails NodeInstallCancelled; what the manager wrote stays.",
  input: z.object({}),
  output: z.object({ cancelled: z.string().nullable() }),
  tags: { mutating: true },
});
