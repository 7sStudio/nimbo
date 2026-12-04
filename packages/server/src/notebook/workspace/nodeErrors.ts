// The failures of the node commands: a Node that cannot be found or is too old for the kernels, an .nvmrc that cannot
// be written, and node.install's: no version manager, one install at a time, cancelled, timed out, or a manager that
// ended without installing.
import type { NodeManager } from "@jsnb/core";
import { JsnbError } from "@jsnb/core";

/** Where nvm says how to install it. */
export const nvmInstallPage = "https://github.com/nvm-sh/nvm#installing-and-updating";

/** node.use found no Node: no installed version matches, or the path is no Node that answers its version. */
export class NodeNotFound extends JsnbError {
  declare readonly data: { readonly version?: string; readonly path?: string };
  constructor(data: NodeNotFound["data"]) {
    super({
      name: "NodeNotFound",
      message:
        data.path === undefined
          ? `No installed Node matches ${data.version ?? ""}: install it (node.install), or name another version.`
          : `${data.path} is not a Node that answers its version.`,
      data,
    });
  }
}

/** node.use was given a Node the kernels cannot run on. */
export class NodeUnusable extends JsnbError {
  declare readonly data: {
    readonly path: string;
    readonly version: string;
    readonly minimum: number;
  };
  constructor(data: NodeUnusable["data"]) {
    super({
      name: "NodeUnusable",
      message: `Kernels need Node ${String(data.minimum)} or later; ${data.path} is Node ${data.version}.`,
      data,
    });
  }
}

/** node.pin found something other than a regular file at .nvmrc (a link, a folder): it is left alone. */
export class NodePinRefused extends JsnbError {
  declare readonly data: { readonly path: string; readonly reason: string };
  constructor(data: NodePinRefused["data"]) {
    super({
      name: "NodePinRefused",
      message: `${data.path} was not written: ${data.reason}.`,
      data,
    });
  }
}

/** No version manager node.install can run. */
export class NodeManagerMissing extends JsnbError {
  declare readonly data: { readonly reason: string; readonly page: string };
  constructor(reason: string) {
    super({
      name: "NodeManagerMissing",
      message:
        reason === "nvm not found"
          ? `nvm is not installed. Install it (${nvmInstallPage}), then install Node again.`
          : `No version manager to install with: ${reason}. Install Node with the one you use.`,
      data: { reason, page: nvmInstallPage },
    });
  }
}

/** Another node.install is under way. */
export class NodeInstallBusy extends JsnbError {
  declare readonly data: { readonly version: string };
  constructor(data: NodeInstallBusy["data"]) {
    super({
      name: "NodeInstallBusy",
      message: `Node ${data.version} is being installed; wait for it, or cancel it (node.cancel).`,
      data,
    });
  }
}

type Run = { readonly version: string; readonly manager: NodeManager };

/** node.cancel stopped the install; what the manager wrote stays. */
export class NodeInstallCancelled extends JsnbError {
  declare readonly data: Run;
  constructor(data: Run, options: { readonly cause?: unknown } = {}) {
    super({
      name: "NodeInstallCancelled",
      message: `Installing Node ${data.version} was cancelled and ${data.manager} stopped.`,
      data,
      ...options,
    });
  }
}

/** The manager ran past the install timeout and was killed. */
export class NodeInstallTimedOut extends JsnbError {
  declare readonly data: Run & { readonly timeoutMs: number };
  constructor(data: NodeInstallTimedOut["data"], options: { readonly cause?: unknown } = {}) {
    super({
      name: "NodeInstallTimedOut",
      message: `${data.manager} did not finish installing Node ${data.version} within ${String(data.timeoutMs / 1000)} s and was stopped. Check the network, then try again.`,
      data,
      ...options,
    });
  }
}

/** The manager ended without installing: its decisive line, what to do, the end of its output. */
export class NodeNotInstalled extends JsnbError {
  declare readonly data: Run & {
    readonly exitCode: number | null;
    readonly output: string;
    readonly reason?: string;
    readonly remedy?: string;
  };
  constructor(data: NodeNotInstalled["data"]) {
    const head = `${data.manager} could not install Node ${data.version}`;
    super({
      name: "NodeNotInstalled",
      message:
        data.reason === undefined
          ? `${head} (exit code ${String(data.exitCode)}). Its output ends with: ${data.output}`
          : `${head}: ${data.reason}.${data.remedy === undefined ? "" : ` ${data.remedy}`}`,
      data,
    });
  }
}
