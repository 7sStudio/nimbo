// The Nodes of the machine as the node commands give them: each binary found with where it comes from and whether the
// kernels can run on it, which one the kernels run on and why, and what the workspace's .nvmrc or .node-version asks.
import { z } from "zod";

/** Where a Node binary was found: a version manager's folder, Homebrew, a folder of PATH, or the daemon's own. */
export const NodeSource = z.enum([
  "daemon",
  "nvm",
  "fnm",
  "volta",
  "asdf",
  "mise",
  "n",
  "homebrew",
  "path",
  "nvm-windows",
  "program-files",
]);
export type NodeSource = z.infer<typeof NodeSource>;

/** One Node binary of the machine: its version, its path (as found; links resolved to the same file are one entry),
 * where it was found, and whether the kernels can run on it (`reason` says why not, as "needs Node 26+"). */
export const NodeInstall = z
  .object({
    version: z.string(),
    path: z.string(),
    sources: z.array(NodeSource).readonly(),
    usable: z.boolean(),
    reason: z.string().optional(),
  })
  .readonly();
export type NodeInstall = z.infer<typeof NodeInstall>;

/** Why the kernels run on the Node they do: the kernel.nodePath setting, the workspace's .nvmrc or .node-version, or the
 * daemon's own Node. */
export const NodeFrom = z.enum(["setting", ".nvmrc", ".node-version", "daemon"]);
export type NodeFrom = z.infer<typeof NodeFrom>;

/** What the workspace asks for: the file, its version as written (`22`, `v22.3.0`, `lts/jod`, `lts/*`, `node`), and
 * the best installed match (`version` and `path` null when none is installed; `usable` false when the match is too old
 * for the kernels). */
export const NodeWanted = z
  .object({
    file: z.enum([".nvmrc", ".node-version"]),
    spec: z.string(),
    version: z.string().nullable(),
    path: z.string().nullable(),
    usable: z.boolean(),
  })
  .readonly();
export type NodeWanted = z.infer<typeof NodeWanted>;

/** The version managers node.install can run. */
export const NodeManager = z.enum(["nvm", "fnm", "mise", "asdf"]);
export type NodeManager = z.infer<typeof NodeManager>;

/** A version node.install takes: one to three numbers, a leading `v` allowed (`22`, `22.3`, `v22.3.0`). Nothing else
 * ever reaches a version manager's command line. */
export const nodeInstallVersionPattern = /^v?\d{1,3}(?:\.\d{1,5}){0,2}$/u;

/** Whether `text` is a version node.install takes. */
export const isNodeInstallVersion = (text: string): boolean =>
  nodeInstallVersionPattern.test(text.trim());
